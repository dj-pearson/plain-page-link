import { Check, X, ExternalLink } from 'lucide-react';

/**
 * BeforeAfterComparison Component
 * Shows Instagram bio with generic link tool vs AgentBio
 */
export function BeforeAfterComparison() {
  return (
    <div id="comparison" className="scroll-mt-24">
      <div className="grid md:grid-cols-2 gap-x-8 gap-y-12 max-w-5xl mx-auto">
        {/* Before: Generic Link Tool */}
        <div className="relative">
          <div className="absolute -top-4 left-4 bg-red-600 text-white px-4 py-2 rounded-lg text-sm font-semibold z-10">
            Generic link tool
          </div>
          <div className="bg-gray-50 rounded-xl p-8 pt-12">
            {/* Mock Instagram Profile */}
            <div className="bg-white rounded-lg p-6 mb-6">
              <div className="flex items-center gap-4 mb-4">
                <div className="w-20 h-20 rounded-full bg-gray-300" />
                <div>
                  <div className="font-semibold text-gray-900">@youragent</div>
                  <div className="text-sm text-gray-600">Real Estate Agent</div>
                </div>
              </div>
              <div className="text-sm text-gray-700 mb-3">
                Helping families find their dream homes
              </div>
              <a href="#" className="text-brand-600 text-sm font-medium flex items-center gap-1">
                linktr.ee/youragent
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>

            {/* Problems List */}
            <div className="space-y-3">
              <div className="flex items-start gap-3 text-sm">
                <X className="h-5 w-5 text-red-500 flex-shrink-0 mt-0.5" />
                <span className="text-muted-foreground">
                  No way to showcase sold properties or track record
                </span>
              </div>
              <div className="flex items-start gap-3 text-sm">
                <X className="h-5 w-5 text-red-500 flex-shrink-0 mt-0.5" />
                <span className="text-muted-foreground">
                  Generic contact forms don&apos;t qualify leads
                </span>
              </div>
              <div className="flex items-start gap-3 text-sm">
                <X className="h-5 w-5 text-red-500 flex-shrink-0 mt-0.5" />
                <span className="text-muted-foreground">
                  Can&apos;t display active listings with photos and prices
                </span>
              </div>
              <div className="flex items-start gap-3 text-sm">
                <X className="h-5 w-5 text-red-500 flex-shrink-0 mt-0.5" />
                <span className="text-muted-foreground">
                  No buyer/seller specific forms or home valuation
                </span>
              </div>
              <div className="flex items-start gap-3 text-sm">
                <X className="h-5 w-5 text-red-500 flex-shrink-0 mt-0.5" />
                <span className="text-muted-foreground">
                  Limited analytics - can&apos;t track lead sources
                </span>
              </div>
              <div className="flex items-start gap-3 text-sm">
                <X className="h-5 w-5 text-red-500 flex-shrink-0 mt-0.5" />
                <span className="text-muted-foreground">
                  Looks like every other agent&apos;s profile
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* After: AgentBio */}
        <div className="relative">
          <div className="absolute -top-4 left-4 bg-brand-600 text-white px-4 py-2 rounded-lg text-sm font-semibold z-10">
            With AgentBio
          </div>
          <div className="bg-gray-50 rounded-xl p-8 pt-12">
            {/* Mock Instagram Profile */}
            <div className="bg-white rounded-lg p-6 mb-6">
              <div className="flex items-center gap-4 mb-4">
                <div className="w-20 h-20 rounded-full bg-brand-600" />
                <div>
                  <div className="font-semibold text-gray-900">@youragent</div>
                  <div className="text-sm text-gray-600">Real Estate Agent</div>
                </div>
              </div>
              <div className="text-sm text-gray-700 mb-3">
                Helping families find their dream homes
              </div>
              <a href="#" className="text-brand-600 text-sm font-medium flex items-center gap-1">
                agentbio.net/youragent
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>

            {/* Benefits List */}
            <div className="space-y-3">
              <div className="flex items-start gap-3 text-sm">
                <Check className="h-5 w-5 text-brand-600 flex-shrink-0 mt-0.5" />
                <span className="text-foreground font-medium">
                  Show your sold homes with photos
                </span>
              </div>
              <div className="flex items-start gap-3 text-sm">
                <Check className="h-5 w-5 text-brand-600 flex-shrink-0 mt-0.5" />
                <span className="text-foreground font-medium">
                  Buyer & seller forms with automatic lead scoring
                </span>
              </div>
              <div className="flex items-start gap-3 text-sm">
                <Check className="h-5 w-5 text-brand-600 flex-shrink-0 mt-0.5" />
                <span className="text-foreground font-medium">
                  Featured listings with price, beds/baths, MLS#
                </span>
              </div>
              <div className="flex items-start gap-3 text-sm">
                <Check className="h-5 w-5 text-brand-600 flex-shrink-0 mt-0.5" />
                <span className="text-foreground font-medium">
                  Home valuation requests & property inquiries
                </span>
              </div>
              <div className="flex items-start gap-3 text-sm">
                <Check className="h-5 w-5 text-brand-600 flex-shrink-0 mt-0.5" />
                <span className="text-foreground font-medium">
                  Analytics: views, clicks and where each lead came from
                </span>
              </div>
              <div className="flex items-start gap-3 text-sm">
                <Check className="h-5 w-5 text-brand-600 flex-shrink-0 mt-0.5" />
                <span className="text-foreground font-medium">
                  Professional themes designed for real estate
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* CTA */}
      <div className="text-center mt-12">
        <a
          href="/auth/register"
          className="inline-flex items-center gap-2 px-8 py-4 bg-brand-600 text-white rounded-lg font-bold hover:bg-brand-700 transition-colors"
        >
          Start With AgentBio Free
        </a>
        <p className="text-sm text-muted-foreground mt-3">No credit card required</p>
      </div>
    </div>
  );
}
