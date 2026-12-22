import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { ArticleCardByline } from '@/components/blog/ArticleCardByline';
import { useArticleAuthors } from '@/hooks/useArticleAuthors';
import { Search, Calendar, Eye, ArrowRight } from 'lucide-react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

interface BlogSectionProps {
  limit?: number;
  showSearch?: boolean;
  showFilters?: boolean;
}

export function BlogSection({
  limit = 6,
  showSearch = true,
  showFilters = true,
}: BlogSectionProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('all');

  const { data: articles = [], isLoading } = useQuery({
    queryKey: ['published-articles'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('articles')
        .select('*')
        .eq('status', 'published')
        .order('published_at', { ascending: false })
        .limit(limit);

      if (error) throw error;
      return data;
    },
  });

  // One batched profiles lookup for every card, as on /blog (US-399, US-407).
  const authors = useArticleAuthors(articles);

  const categories = [
    'all',
    'Real Estate Tips',
    'Market Insights',
    'Buying Guide',
    'Selling Guide',
    'Investment',
    'Neighborhood Guides',
    'Home Improvement',
    'General',
  ];

  const filteredArticles = articles.filter((article) => {
    const matchesSearch =
      !searchQuery ||
      article.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      article.excerpt?.toLowerCase().includes(searchQuery.toLowerCase()) ||
      article.tags?.some((tag: string) => tag.toLowerCase().includes(searchQuery.toLowerCase()));

    const matchesCategory = selectedCategory === 'all' || article.category === selectedCategory;

    return matchesSearch && matchesCategory;
  });

  return (
    <section className="py-16 bg-muted/30">
      <div className="container mx-auto px-4">
        {/* Header */}
        <div className="text-center mb-12">
          <h2 className="text-4xl font-bold mb-4">Latest Real Estate Insights</h2>
          <p className="text-xl text-muted-foreground max-w-2xl mx-auto">
            Expert advice, market trends, and guides to help you succeed in real estate
          </p>
        </div>

        {/* Search and Filters */}
        {(showSearch || showFilters) && (
          <div className="flex flex-col sm:flex-row gap-4 mb-8 max-w-4xl mx-auto">
            {showSearch && (
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search articles, topics, or keywords..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-10"
                />
              </div>
            )}
            {showFilters && (
              <Select value={selectedCategory} onValueChange={setSelectedCategory}>
                {/*
                  US-206: this was the one CRITICAL axe violation on the landing
                  page. A Radix SelectTrigger takes its accessible name from the
                  value it is showing, and SelectValue with no placeholder shows
                  nothing when the selected value has no matching item — which is
                  the state a visitor lands in whenever the article list is
                  empty. A screen reader announced "button", with no indication
                  of what it filters.
                */}
                <SelectTrigger
                  className="w-full sm:w-[200px]"
                  aria-label="Filter articles by category"
                >
                  <SelectValue placeholder="All Categories" />
                </SelectTrigger>
                <SelectContent>
                  {categories.map((category) => (
                    <SelectItem key={category} value={category}>
                      {category === 'all' ? 'All Categories' : category}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
        )}

        {/* Articles Grid */}
        {isLoading ? (
          <div className="text-center py-12">
            <p className="text-muted-foreground">Loading articles...</p>
          </div>
        ) : filteredArticles.length === 0 ? (
          <div className="text-center py-12">
            <p className="text-muted-foreground">No articles found</p>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 mb-8">
              {filteredArticles.map((article) => (
                <Link key={article.id} to={`/blog/${article.slug}`}>
                  <Card className="h-full hover:shadow-xl transition-all duration-300 cursor-pointer group">
                    {article.featured_image_url && (
                      <div className="overflow-hidden rounded-t-lg">
                        <img
                          src={article.featured_image_url}
                          alt={article.title}
                          width={400}
                          height={192}
                          loading="lazy"
                          decoding="async"
                          className="w-full h-48 object-cover transition-transform duration-300 group-hover:scale-105"
                        />
                      </div>
                    )}
                    <CardHeader>
                      <div className="flex items-center gap-2 mb-2 flex-wrap">
                        <Badge variant="secondary">{article.category}</Badge>
                        {article.tags?.slice(0, 2).map((tag) => (
                          <Badge key={tag} variant="outline" className="text-xs">
                            {tag}
                          </Badge>
                        ))}
                      </div>
                      <CardTitle className="line-clamp-2 group-hover:text-primary transition-colors">
                        {article.title}
                      </CardTitle>
                      <CardDescription className="line-clamp-3">{article.excerpt}</CardDescription>
                      <ArticleCardByline
                        author={article.author_id ? authors.get(article.author_id) : undefined}
                      />
                    </CardHeader>
                    <CardFooter className="flex items-center justify-between text-sm text-muted-foreground">
                      <div className="flex items-center gap-1">
                        <Calendar className="h-4 w-4" />
                        {article.published_at
                          ? new Date(article.published_at).toLocaleDateString()
                          : '—'}
                      </div>
                      <div className="flex items-center gap-1">
                        <Eye className="h-4 w-4" />
                        {article.view_count} views
                      </div>
                    </CardFooter>
                  </Card>
                </Link>
              ))}
            </div>

            {/* View All Button */}
            <div className="text-center">
              <Link to="/blog">
                <Button size="lg" className="gap-2">
                  View All Articles
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </Link>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
