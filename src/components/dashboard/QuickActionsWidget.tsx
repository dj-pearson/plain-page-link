/**
 * Quick Actions Widget
 * Provides one-click access to common dashboard tasks
 */

import { Link } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Plus,
  Eye,
  Link as LinkIcon,
  MessageSquare,
  BarChart3,
  Home,
  Star,
  Palette,
  FileText,
} from 'lucide-react';

interface QuickAction {
  id: string;
  label: string;
  icon: React.ReactNode;
  href: string;
}

export function QuickActionsWidget({ username }: { username?: string | null }) {
  const actions: QuickAction[] = [
    {
      id: 'add-listing',
      label: 'Add Listing',
      icon: <Home className="w-5 h-5" />,
      href: '/dashboard/listings?action=new',
    },
    {
      id: 'add-link',
      label: 'Add Link',
      icon: <LinkIcon className="w-5 h-5" />,
      href: '/dashboard/links?action=new',
    },
    // No address to open until the profile has loaded.
    ...(username
      ? [
          {
            id: 'view-profile',
            label: 'View Profile',
            icon: <Eye className="w-5 h-5" />,
            href: `/${username}`,
          },
        ]
      : []),
    {
      id: 'check-leads',
      label: 'Check Leads',
      icon: <MessageSquare className="w-5 h-5" />,
      href: '/dashboard/leads',
    },
    {
      id: 'view-analytics',
      label: 'Analytics',
      icon: <BarChart3 className="w-5 h-5" />,
      href: '/dashboard/analytics',
    },
    {
      id: 'add-testimonial',
      label: 'Add Review',
      icon: <Star className="w-5 h-5" />,
      href: '/dashboard/testimonials?action=new',
    },
    {
      id: 'customize-theme',
      label: 'Customize',
      icon: <Palette className="w-5 h-5" />,
      href: '/dashboard/theme',
    },
    {
      id: 'page-builder',
      label: 'Page Builder',
      icon: <FileText className="w-5 h-5" />,
      href: '/dashboard/page-builder',
    },
  ];

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-lg flex items-center gap-2">
          <Plus className="w-5 h-5 text-primary" />
          Quick Actions
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3">
          {actions.map((action) => (
            <Link
              key={action.id}
              to={action.href}
              className="flex min-h-[44px] items-center gap-3 rounded-lg border border-border px-3 py-2 text-sm font-medium transition-colors hover:border-brand-600 hover:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="shrink-0 text-primary" aria-hidden="true">
                {action.icon}
              </span>
              {action.label}
            </Link>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
