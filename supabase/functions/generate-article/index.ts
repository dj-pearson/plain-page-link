import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7";
import { getCorsHeaders } from '../_shared/cors.ts';
import { getAuthenticatedUser, isServiceRoleRequest } from '../_shared/service-auth.ts';
import { successResponse, errorResponse, handleUnexpectedError } from '../_shared/response.ts';
import { checkRateLimitDb } from '../_shared/rate-limiter.ts';
import { getFunctionsUrl } from '../_shared/env.ts';
import { CLAUDE_DEFAULT_MODEL, claudeText, ClaudeRefusalError } from '../_shared/anthropic.ts';

// Timeout constants
const AI_API_TIMEOUT_MS = 120000; // 2 minutes for AI generation
const FUNCTION_INVOKE_TIMEOUT_MS = 30000; // 30 seconds for cascading functions

/**
 * Fetch with timeout using AbortController
 */
async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    return response;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Invoke a Supabase function with timeout
 */
async function invokeFunctionWithTimeout(
  supabase: ReturnType<typeof createClient>,
  functionName: string,
  body: Record<string, unknown>,
  timeoutMs: number
): Promise<{ data: unknown; error: Error | null }> {
  return Promise.race([
    supabase.functions.invoke(functionName, { body }),
    new Promise<{ data: null; error: Error }>((_, reject) =>
      setTimeout(() => reject(new Error(`Function ${functionName} timed out after ${timeoutMs}ms`)), timeoutMs)
    ).catch(error => ({ data: null, error }))
  ]);
}

export default async (req: Request) => {
  console.log(`[generate-article] Request received: ${req.method} from ${req.headers.get('origin') || 'no-origin'}`);

  const corsHeaders = getCorsHeaders(req.headers.get('origin'));
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // Parse request body with error handling
    let requestBody: Record<string, unknown>;
    try {
      const bodyText = await req.text();
      console.log(`[generate-article] Request body length: ${bodyText.length} chars`);
      requestBody = bodyText ? JSON.parse(bodyText) : {};
    } catch (parseError) {
      console.error('[generate-article] Failed to parse request body:', parseError);
      return errorResponse('Invalid JSON in request body', 'REQUEST_VALIDATION_FAILED', req);
    }

    const { topic, category, keywords, customInstructions, autoSelectKeyword = true } = requestBody;

    const CLAUDE_API_KEY = Deno.env.get("CLAUDE_API_KEY");
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    // Detailed environment variable validation for debugging
    const missingEnvVars: string[] = [];
    if (!CLAUDE_API_KEY) missingEnvVars.push('CLAUDE_API_KEY');
    if (!SUPABASE_URL) missingEnvVars.push('SUPABASE_URL');
    if (!SUPABASE_SERVICE_ROLE_KEY) missingEnvVars.push('SUPABASE_SERVICE_ROLE_KEY');

    if (missingEnvVars.length > 0) {
      console.error(`[generate-article] Missing environment variables: ${missingEnvVars.join(', ')}`);
      return errorResponse(`Missing required environment variables: ${missingEnvVars.join(', ')}`, 'INTERNAL_SERVER_ERROR', req, 500);
    }

    // Never log any portion of the service-role key (it is the RLS-bypass master secret).
    console.log(`[generate-article] Environment validated. Service Role Key present: ${!!SUPABASE_SERVICE_ROLE_KEY}`);

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      }
    });

    // Authenticate: accept EITHER a service-role request (Make.com/server) OR a
    // valid user JWT. Do NOT proceed on failure — getAuthenticatedUser returns
    // null both for service-role and for unauthenticated callers, so a bare
    // anon-key request (which satisfies verify_jwt) must be rejected explicitly.
    let userId: string | null = null;
    const serviceRole = isServiceRoleRequest(req);

    if (serviceRole) {
      console.log('[generate-article] Authenticated via service role key');
    } else {
      userId = await getAuthenticatedUser(req, supabase);
      if (!userId) {
        return errorResponse(
          'Authentication required',
          'UNAUTHORIZED',
          req,
          401
        );
      }
      console.log('[generate-article] User authenticated with ID:', userId);

      // Rate-limit this expensive AI generation per user so a single account
      // can't run up the model bill. Service-role automation is exempt.
      const rateLimit = await checkRateLimitDb(supabase, `user:${userId}`, 'generate-article', {
        maxRequests: 10,
        windowSeconds: 60,
        // Fail closed: if the limiter is unavailable there is nothing between
        // one account and an unbounded model bill, which is the cost this
        // limit exists to cap (US-098).
        failClosed: true,
      });
      if (!rateLimit.allowed) {
        return errorResponse(
          'Too many generation requests. Please try again shortly.',
          'RATE_LIMITED',
          req,
          429
        );
      }
    }

    // Priority order: 1) Queued suggestions, 2) Unused keywords, 3) AI suggestions
    let selectedTopic: string = (topic as string) || '';
    let selectedKeywordId = null;
    let selectedKeywords: string[] = (keywords as string[]) || [];
    let selectedSuggestionId = null;
    let articleCategory = category;

    if (!selectedTopic && autoSelectKeyword) {
      // PRIORITY 1: Check for queued content suggestions
      const { data: queuedSuggestions, error: suggestionError } = await supabase
        .from('content_suggestions')
        .select('id, topic, category, keywords')
        .eq('status', 'queued')
        .order('priority', { ascending: false })
        .limit(1);

      if (!suggestionError && queuedSuggestions && queuedSuggestions.length > 0) {
        const suggestion = queuedSuggestions[0];
        selectedTopic = suggestion.topic;
        selectedKeywords = suggestion.keywords || [];
        selectedSuggestionId = suggestion.id;
        articleCategory = articleCategory || suggestion.category;
        console.log('[generate-article] Auto-selected queued suggestion:', suggestion.topic);

        // Mark suggestion as in progress
        await supabase
          .from('content_suggestions')
          .update({ status: 'in_progress' })
          .eq('id', suggestion.id);
      } else {
        // PRIORITY 2: Find unused or least-used keyword
        const { data: unusedKeywords, error: keywordError } = await supabase
          .from('keywords')
          .select('id, keyword, category')
          .eq('is_active', true)
          .order('usage_count', { ascending: true })
          .order('last_used_at', { ascending: true, nullsFirst: true })
          .limit(1);

        if (keywordError) {
          console.error('[generate-article] Error fetching keyword:', keywordError);
        } else if (unusedKeywords && unusedKeywords.length > 0) {
          const selectedKeyword = unusedKeywords[0];
          selectedTopic = selectedKeyword.keyword;
          selectedKeywordId = selectedKeyword.id;
          selectedKeywords = [selectedKeyword.keyword];
          console.log('[generate-article] Auto-selected keyword:', selectedKeyword.keyword);
        } else {
          // PRIORITY 3: No keywords or suggestions, generate AI suggestion on-the-fly
          console.log('[generate-article] No queued suggestions or keywords, generating AI suggestion...');

          const suggestResponse = await invokeFunctionWithTimeout(
            supabase as any,
            'generate-content-suggestions',
            { count: 1 },
            FUNCTION_INVOKE_TIMEOUT_MS
          );

          const suggestData = suggestResponse.data as { suggestions?: Array<{ topic: string; keywords?: string[]; id: string; category?: string }> } | null;
          if (!suggestResponse.error && suggestData?.suggestions?.[0]) {
            const aiSuggestion = suggestData.suggestions[0];
            selectedTopic = aiSuggestion.topic;
            selectedKeywords = aiSuggestion.keywords || [];
            selectedSuggestionId = aiSuggestion.id;
            articleCategory = articleCategory || aiSuggestion.category;
            console.log('[generate-article] Generated AI suggestion:', aiSuggestion.topic);

            // Mark as in progress
            await supabase
              .from('content_suggestions')
              .update({ status: 'in_progress' })
              .eq('id', aiSuggestion.id);
          }
        }
      }
    }

    if (!selectedTopic) {
      // Final fallback
      selectedTopic = "Professional real estate agent portfolio link";
      selectedKeywords = [selectedTopic];
      console.log("[generate-article] No content sources found; using fallback topic");
    }

    // Claude configuration
    const claudeModel = CLAUDE_DEFAULT_MODEL;
    // Thinking is always on for sonnet-5-6 and counts against max_tokens.
    const maxTokens = 16000;
    const apiEndpoint = "https://api.anthropic.com/v1/messages";

    console.log("[generate-article] Generating article:", { topic: selectedTopic, category: articleCategory });

    // Build prompt for article generation
    let prompt = `Write a comprehensive, SEO-optimized blog article about: ${selectedTopic}`;

    if (articleCategory) {
      prompt += `\n\nCategory: ${articleCategory}`;
    }

    if (selectedKeywords && selectedKeywords.length > 0) {
      prompt += `\n\nTarget Keywords: ${selectedKeywords.join(', ')}`;
      prompt += `\n\nIMPORTANT: Focus the article specifically on the keyword "${selectedKeywords[0]}" and naturally incorporate related keywords throughout the content.`;
    }
    
    if (customInstructions) {
      prompt += `\n\nAdditional Instructions: ${customInstructions}`;
    }

    prompt += `\n\nYou are a real estate marketing content strategist writing for licensed real estate agents.

PRIMARY OBJECTIVES:
- Educate real estate agents on practical marketing tactics
- Position mobile-optimized link-in-bio profiles (AgentBio.net) as the solution
- Drive traffic to agents' bio pages and encourage profile creation
- Focus on lead generation, social media conversion, and portfolio showcase

TARGET AUDIENCE:
- Solo agents (2-15 years experience, $50K-150K income)
- Active on Instagram, Facebook, TikTok
- Managing own marketing on limited budget
- Need quick, mobile-first solutions

ARTICLE STRUCTURE:
- 1,200-1,800 words total
- Write in Markdown format with # for title, ## and ### for sections
- Hook: Start with a relatable pain point agents face (e.g., "losing leads from Instagram", "can't afford $5K website")
- Educational Value: Provide 3-5 actionable tactics/insights about the topic
- Natural Integration: Reference how a professional bio link solves problems (WITHOUT being overly promotional)
- Call-to-Action: End with specific next steps that benefit from a link-in-bio tool

CONTENT REQUIREMENTS:
- Conversational, practical tone (avoid jargon)
- Use specific examples (e.g., "when a buyer texts asking about the 3BR listing")
- Short paragraphs (2-4 sentences)
- Bullet points for scanability
- Bold key phrases for emphasis
- Section headers that answer questions agents google
- End with "Next Steps" action list (2-3 bullets)

KEY THEMES TO WEAVE IN:
✓ Mobile-first marketing (80% of traffic is mobile)
✓ Converting social followers to qualified leads
✓ Portfolio showcase importance
✓ Speed of updates vs. traditional websites
✓ Consolidating multiple tools into one profile
✓ Professional credibility markers
✓ Budget-friendly solutions for solo agents

TONE EXAMPLES:
✓ "Most agents lose leads at the handoff between Instagram and their website..."
✓ "Here's what top producers do differently with their bio links..."
✓ "You don't need a $10K website to look professional—you need the right setup..."

AVOID:
✗ Generic advice that applies to any business
✗ Heavy product pitching (let value speak for itself)
✗ Outdated tactics (newspaper ads, cold calling focus)
✗ Overuse of "game-changer," "revolutionary" hype language
✗ Writing for homebuyers/sellers (focus on AGENTS as the audience)

SEO KEYWORDS TO NATURALLY INCLUDE:
real estate link in bio, agent bio page, real estate Instagram marketing, 
property showcase, listing portfolio, real estate lead generation, agent profile,
mobile real estate marketing`;

    // Build Claude API request
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "x-api-key": CLAUDE_API_KEY,
      "anthropic-version": "2023-06-01"
    };

    const systemMessage = "You are an expert real estate marketing content writer specializing in agent education and lead generation strategies. Write practical, actionable content that helps real estate agents grow their business through modern digital marketing tactics.";
    
    const aiRequestBody = {
      model: claudeModel,
      max_tokens: maxTokens,
      messages: [
        { role: "user", content: prompt }
      ],
      system: systemMessage,
    };

    // Call Claude API to generate article with timeout
    console.log(`[generate-article] Calling Claude API: ${apiEndpoint}`);
    let aiResponse: Response;
    try {
      aiResponse = await fetchWithTimeout(
        apiEndpoint,
        {
          method: "POST",
          headers,
          body: JSON.stringify(aiRequestBody),
        },
        AI_API_TIMEOUT_MS
      );
    } catch (fetchError) {
      const errorMessage = fetchError instanceof Error ? fetchError.message : 'Unknown fetch error';
      console.error('[generate-article] AI API fetch failed:', errorMessage);

      // Check if it was a timeout (AbortError)
      if (fetchError instanceof Error && fetchError.name === 'AbortError') {
        return errorResponse('AI service timed out. Please try again.', 'ARTICLE_GENERATE_FAILED', req, 504);
      }

      return errorResponse(`AI service unavailable: ${errorMessage}`, 'ARTICLE_GENERATE_FAILED', req, 502);
    }

    if (!aiResponse.ok) {
      const errorText = await aiResponse.text();
      console.error("[generate-article] Claude API error:", aiResponse.status, errorText);
      let friendly = "Claude API error";
      const status = aiResponse.status;
      if (status === 429) {
        friendly = "Rate limit exceeded, please try again shortly.";
      } else if (status === 400) {
        friendly = "Invalid request. Please try a simpler topic or fewer instructions.";
      } else if (status === 401) {
        friendly = "Invalid API key. Please check your CLAUDE_API_KEY.";
      }
      return errorResponse(`${friendly}: ${status}`, 'ARTICLE_GENERATE_FAILED', req, 200);
    }

    let aiData: Record<string, unknown>;
    try {
      aiData = await aiResponse.json();
    } catch (jsonError) {
      console.error('[generate-article] Failed to parse AI response as JSON:', jsonError);
      return errorResponse('AI service returned invalid response format', 'ARTICLE_GENERATE_FAILED', req, 502);
    }

    // Extract content from Claude response
    let content = '';
    try {
      content = claudeText(aiData);
    } catch (e) {
      if (e instanceof ClaudeRefusalError) {
        return errorResponse('Claude declined to write this article. Try a different topic.', 'ARTICLE_GENERATE_FAILED', req, 502);
      }
      throw e;
    }

    // Validate that content was actually generated
    if (!content || content.trim().length < 100) {
      console.error('[generate-article] Claude returned empty or too short content:', content?.length || 0);
      return errorResponse('Claude API returned insufficient content. Please try again.', 'ARTICLE_GENERATE_FAILED', req, 502);
    }

    console.log(`[generate-article] Claude returned ${content.length} chars of content`);

    // Extract title from content (first # heading)
    const titleMatch = content.match(/^#\s+(.+)$/m);
    const title = titleMatch ? titleMatch[1] : selectedTopic;

    // Generate base slug from title
    let slug = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');

    // Check if slug exists and append timestamp if needed
    const { data: existingSlugs } = await supabase
      .from('articles')
      .select('slug')
      .like('slug', `${slug}%`);

    if (existingSlugs && existingSlugs.length > 0) {
      const timestamp = Date.now().toString(36); // Base36 for shorter string
      slug = `${slug}-${timestamp}`;
      console.log(`[generate-article] Slug collision detected, using: ${slug}`);
    }

    // Extract excerpt (first paragraph after title)
    const excerptMatch = content.match(/^#.+?\n\n(.+?)(?:\n\n|$)/s);
    const excerpt = excerptMatch ? excerptMatch[1].substring(0, 200) + '...' : '';

    // Generate SEO title and description
    const seoTitle = title.length > 60 ? title.substring(0, 57) + '...' : title;
    const seoDescription = excerpt.length > 160 ? excerpt.substring(0, 157) + '...' : excerpt;

    // Save article to database and auto-publish
    const { data: insertedArticle, error: insertError } = await supabase
      .from('articles')
      .insert({
        title,
        slug,
        content,
        excerpt,
        seo_title: seoTitle,
        seo_description: seoDescription,
        seo_keywords: selectedKeywords,
        category: articleCategory || 'General',
        tags: selectedKeywords || [],
        keyword_id: selectedKeywordId,
        generated_from_suggestion_id: selectedSuggestionId,
        author_id: userId,
        status: 'published',
        published_at: new Date().toISOString()
      })
      .select()
      .single();

    if (insertError) {
      console.error("[generate-article] Error saving article:", insertError);
      return errorResponse(`Failed to save article: ${insertError.message}`, 'ARTICLE_GENERATE_FAILED', req, 500);
    }

    console.log("[generate-article] Article generated and saved successfully");

    // Update suggestion status if article was generated from a suggestion
    if (selectedSuggestionId) {
      await supabase
        .from('content_suggestions')
        .update({ 
          status: 'completed',
          generated_article_id: insertedArticle.id
        })
        .eq('id', selectedSuggestionId);
    }

    // Trigger social media post generation and webhook distribution (with timeout)
    try {
      console.log('[generate-article] Triggering social media post generation...');
      
      // Call edge functions server directly (not through Kong/API)
      const functionsUrl = `${getFunctionsUrl()}/publish-article-to-social`;
      console.log('[generate-article] Calling:', functionsUrl);
      
      const socialResponse = await fetchWithTimeout(
        functionsUrl,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
          },
          body: JSON.stringify({ articleId: insertedArticle.id }),
        },
        FUNCTION_INVOKE_TIMEOUT_MS
      );

      if (!socialResponse.ok) {
        const errorText = await socialResponse.text();
        console.warn('[publish-article-to-social] Failed with status:', socialResponse.status);
        console.warn('[publish-article-to-social] Error response:', errorText);
      } else {
        const result = await socialResponse.json();
        console.log('[generate-article] Social post triggered successfully');
      }
    } catch (socialError) {
      console.warn('[generate-article] Social post trigger failed (non-critical):', socialError instanceof Error ? socialError.message : socialError);
      // Don't fail the article generation if social posting fails
    }

    return successResponse({ article: insertedArticle }, req);

  } catch (error) {
    console.error("[generate-article] Error generating article:", error);
    return handleUnexpectedError(error, req);
  }
};
