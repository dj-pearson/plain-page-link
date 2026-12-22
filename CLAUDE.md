# CLAUDE.md - AI Assistant Guide for AgentBio Platform

**Last Updated:** 2026-01-01
**Platform:** AgentBio Intelligence - AI-Powered Real Estate Platform
**Repository:** plain-page-link

---

## Table of Contents

1. [Project Overview](#project-overview)
2. [Technology Stack](#technology-stack)
3. [Codebase Architecture](#codebase-architecture)
4. [Development Workflow](#development-workflow)
5. [Key Conventions](#key-conventions)
6. [Database Schema](#database-schema)
7. [Common Tasks](#common-tasks)
8. [Security Considerations](#security-considerations)
9. [Performance Guidelines](#performance-guidelines)
10. [Testing Strategy](#testing-strategy)

---

## Project Overview

### What is AgentBio?

AgentBio Intelligence is an AI-powered real estate platform that transforms agents into data-driven closers. It's a modern link-in-bio platform specifically designed for real estate professionals, providing:

- **AI-Powered Intelligence**: Predictive lead scoring, smart property matching, and market intelligence
- **Portfolio Showcase**: Property listings, sold properties, and active listings
- **Lead Management**: CRM, lead capture forms, and behavioral tracking
- **Analytics Dashboard**: Performance tracking, conversion metrics, and engagement patterns
- **Content Marketing**: SEO-optimized blog system
- **PWA Support**: Mobile-first design with offline capabilities

### Business Context

- **Target Users**: Real estate agents, brokers, and property professionals
- **Value Proposition**: ML-scored leads convert 2x better, save 5+ hours/week, close deals 30% faster
- **Competitive Edge**: Data moat that strengthens with every interaction

---

## Technology Stack

### Frontend

- **Framework**: React 18.2 with TypeScript
- **Build Tool**: Vite 7.2 (with SWC for fast compilation)
- **Routing**: React Router DOM v6
- **State Management**:
  - Zustand (global state stores)
  - TanStack Query v5 (server state, caching, data fetching)
- **Styling**:
  - Tailwind CSS 3.4
  - CSS Variables for theming
  - Radix UI components (accessible, unstyled primitives)
- **UI Components**: Custom component library built on Radix UI
- **3D Graphics**: Three.js + React Three Fiber (only the 3D themes an agent can choose)
- **Forms**: React Hook Form + Zod validation
- **Animations**: Framer Motion

### Backend

- **BaaS**: Supabase (PostgreSQL, Auth, Storage, Edge Functions)
- **Database**: PostgreSQL via Supabase
- **Authentication**: Supabase Auth (JWT-based)
- **Storage**: Supabase Storage (for images, avatars, etc.)
- **Edge Functions**: Deno-based Supabase Functions (TypeScript)
- **Real-time**: Supabase Realtime subscriptions

### Deployment & Infrastructure

- **Hosting**: Cloudflare Pages
- **Edge Functions**: Supabase Edge Functions
- **Analytics**: Google Analytics
- **Push Notifications**: none. Push was removed (owner decision 2026-11-07); do not add FCM back without asking
- **CDN**: Cloudflare

### Development Tools

- **Package Manager**: npm
- **TypeScript**: v5.4 with strict mode enabled
- **Linting**: TypeScript compiler checks
- **Version Control**: Git + GitHub

---

## Codebase Architecture

### Directory Structure

```
plain-page-link/
├── src/
│   ├── components/          # Reusable UI components
│   │   ├── ui/             # Base UI components (Radix-based)
│   │   ├── admin/          # Admin panel components
│   │   ├── analytics/      # Analytics display components
│   │   ├── auth/           # Authentication UI components
│   │   ├── blog/           # Blog display components
│   │   ├── dashboard/      # Dashboard widgets
│   │   ├── features/       # Feature showcase components
│   │   ├── forms/          # Form components
│   │   ├── hero/           # Hero section components
│   │   ├── integrations/   # Third-party integration components
│   │   ├── landing/        # Landing page sections
│   │   ├── layout/         # Layout components (headers, footers)
│   │   ├── leads/          # Lead management components
│   │   ├── listings/       # Property listing components
│   │   ├── mobile/         # Mobile-specific components (PWA)
│   │   ├── modals/         # Modal dialogs
│   │   ├── onboarding/     # User onboarding components
│   │   ├── pageBuilder/    # Page builder components
│   │   ├── profile/        # Profile page components
│   │   ├── settings/       # Settings components
│   │   ├── testimonials/   # Testimonial components
│   │   ├── theme/          # Theme customization components
│   │   └── tools/          # Free tools components
│   │
│   ├── pages/              # Route-level page components
│   │   ├── admin/          # Admin dashboard pages
│   │   ├── auth/           # Authentication pages (login, register, etc.)
│   │   ├── dashboard/      # User dashboard pages
│   │   ├── features/       # Feature showcase pages
│   │   ├── landing/        # Marketing landing pages
│   │   │   └── locations/  # Location-specific landing pages
│   │   ├── legal/          # Legal pages (privacy, terms, etc.)
│   │   ├── onboarding/     # User onboarding flow
│   │   ├── public/         # Public-facing pages
│   │   └── tools/          # Free tools (Instagram analyzer, etc.)
│   │
│   ├── hooks/              # Custom React hooks (30+ hooks)
│   │   ├── useProfile.ts       # Profile management
│   │   ├── useListings.ts      # Listing CRUD operations
│   │   ├── useLeads.ts         # Lead management
│   │   ├── useAnalytics.ts     # Analytics tracking
│   │   ├── useSubscription.ts  # Subscription management
│   │   ├── useArticles.ts      # Blog article management
│   │   ├── useTestimonials.ts  # Testimonials management
│   │   └── use*.ts             # Other domain-specific hooks
│   │
│   ├── stores/             # Zustand global state stores
│   │   ├── useAuthStore.ts    # Main auth store (persisted)
│   │   └── pageBuilderStore.ts # Page builder state management
│   │
│   ├── integrations/       # External service integrations
│   │   └── supabase/       # Supabase client & types
│   │       ├── client.ts   # Supabase client instance
│   │       └── types.ts    # Auto-generated DB types
│   │
│   ├── lib/                # Utility libraries & helpers
│   │   ├── errorHandler.ts         # Centralized error handling
│   │   ├── analytics.ts            # Analytics utilities
│   │   ├── lead-scoring.ts         # Lead scoring algorithms
│   │   ├── seo.ts                  # SEO utilities
│   │   ├── pageBuilder.ts          # Page builder utilities
│   │   ├── themes.ts               # Theme definitions
│   │   ├── instagram-bio-analyzer/ # Instagram bio tool
│   │   └── listing-description-generator/ # Listing generator tool
│   │
│   ├── types/              # TypeScript type definitions
│   │   ├── database.ts     # Database table types
│   │   ├── user.ts         # User-related types
│   │   ├── listing.ts      # Listing types
│   │   ├── lead.ts         # Lead types
│   │   └── *.ts            # Other domain types
│   │
│   ├── utils/              # Utility functions
│   │
│   ├── config/             # Configuration files
│   │
│   ├── App.tsx             # Main app component with routes
│   ├── main.tsx            # App entry point
│   └── index.css           # Global styles & CSS variables
│
├── supabase/
│   ├── functions/          # Edge Functions (Deno/TypeScript)
│   │   ├── _shared/        # Shared utilities for functions
│   │   ├── stripe-webhook/ # Stripe payment webhooks
│   │   ├── send-welcome-email/
│   │   ├── generate-article/
│   │   ├── seo-audit/
│   │   └── [60+ functions] # Various backend services (SEO, AI, analytics, etc.)
│   │
│   └── migrations/         # Database migration SQL files
│       └── *.sql           # Timestamped migration files
│
├── public/                 # Static assets
│
├── .github/
│   ├── workflows/          # GitHub Actions CI/CD
│   └── ISSUE_TEMPLATE/     # Issue templates
│
├── package.json            # Dependencies & scripts
├── vite.config.ts          # Vite configuration
├── tsconfig.json           # TypeScript configuration
├── tailwind.config.ts      # Tailwind CSS configuration
├── .env.example            # Environment variable template
├── README.md               # Project documentation
└── CLAUDE.md               # This file
```

### Component Organization

**UI Components (`src/components/ui/`)**
- Based on Radix UI primitives
- Styled with Tailwind CSS
- Accessible by default
- Examples: `button.tsx`, `dialog.tsx`, `input.tsx`, `select.tsx`

**Feature Components (`src/components/[feature]/`)**
- Organized by feature domain
- Contain business logic
- Compose UI components

**Page Components (`src/pages/`)**
- Route-level components
- Lazy-loaded for code splitting (see App.tsx)
- Usually compose multiple feature components

### State Management Strategy

1. **Local Component State**: `useState` for simple, isolated state
2. **Zustand Stores**: Global app state (auth, theme preferences)
3. **TanStack Query**: Server state, caching, and data fetching
4. **URL State**: React Router for route params and search params

### Routing Architecture

**Route Structure:**
- `/` - Public landing page
- `/auth/*` - Authentication flows
- `/dashboard/*` - Protected dashboard routes
- `/:username` - Public user profiles
- `/open-house/:openHouseId` - Public open house sign-in kiosk
- `/blog/*` - Blog and content
- `/features/*` - Feature showcase pages
- `/for/*` - Location-specific landing pages
- `/tools/*` - Free tools (lead gen funnels)
- `/admin/*` - Admin-only routes

**Route Protection:**
- Uses `<ProtectedRoute>` component
- Checks auth state from `useAuthStore`
- Redirects to `/auth/login` if unauthenticated

**Code Splitting:**
- Most pages are lazy-loaded with `React.lazy()`
- Landing page and auth pages are eager-loaded for UX
- See `App.tsx` for lazy loading patterns

---

## Development Workflow

### Getting Started

1. **Clone Repository:**
   ```bash
   git clone https://github.com/dj-pearson/plain-page-link.git
   cd plain-page-link
   ```

2. **Install Dependencies:**
   ```bash
   npm install
   ```

3. **Set Up Environment Variables:**
   ```bash
   cp .env.example .env.local
   ```

   Required variables:
   - `VITE_SUPABASE_URL` - Your Supabase project URL
   - `VITE_SUPABASE_ANON_KEY` - Your Supabase anon/public key
   - `VITE_APP_URL` - Your app URL (e.g., https://agentbio.net)


4. **Start Development Server:**
   ```bash
   npm run dev
   ```
   Server runs on `http://localhost:8080`

5. **Build for Production:**
   ```bash
   npm run build
   ```

6. **Type Check + Build:**
   ```bash
   npm run build:check
   ```

### Git Workflow

This project follows **GitHub Flow**:

1. Create a feature branch from `main`: `git checkout -b feature/my-feature`
2. Make changes and commit with descriptive messages
3. Push to origin: `git push origin feature/my-feature`
4. Open a Pull Request against `main`
5. Address review comments
6. Merge when approved

**Branch Naming:**
- Features: `feature/feature-name`
- Bugs: `fix/bug-description`
- Refactoring: `refactor/what-changed`
- Claude branches: `claude/claude-md-[session-id]`

**Commit Messages:**
- Use present tense: "Add feature" not "Added feature"
- Be descriptive but concise
- Reference issue numbers when applicable

### Development Scripts

```json
{
  "dev": "vite",                    // Start dev server
  "build": "vite build",            // Production build
  "build:check": "tsc --noEmit && vite build",  // Type check + build
  "build:dev": "vite build --mode development", // Dev mode build
  "preview": "vite preview"         // Preview production build locally
}
```

---

## Key Conventions

### TypeScript

**Strict Mode Enabled:**
- All code must be type-safe
- No implicit `any` types
- Unused locals/parameters are errors

**Path Aliases:**
```typescript
// Use @ alias for src imports
import { Button } from '@/components/ui/button';
import { useAuthStore } from '@/stores/useAuthStore';
import { supabase } from '@/integrations/supabase/client';
```

**Type Imports:**
```typescript
// Prefer type imports for clarity
import type { User } from '@supabase/supabase-js';
import type { Profile } from '@/types/database';
```

### React Patterns

**Functional Components:**
```typescript
// Use arrow functions with explicit types
interface MyComponentProps {
  title: string;
  onAction: () => void;
}

export const MyComponent = ({ title, onAction }: MyComponentProps) => {
  return (
    <div>
      <h1>{title}</h1>
      <button onClick={onAction}>Click</button>
    </div>
  );
};
```

**Custom Hooks:**
```typescript
// Start with 'use' prefix
// Return object with named values (not arrays)
export const useListings = (userId: string) => {
  const { data, isLoading, error } = useQuery({
    queryKey: ['listings', userId],
    queryFn: () => fetchListings(userId),
  });

  return { listings: data, isLoading, error };
};
```

**Lazy Loading:**
```typescript
// Lazy load heavy components
const AdminDashboard = lazy(() => import('./pages/admin/AdminDashboard'));

// Wrap in Suspense with fallback
<Suspense fallback={<LoadingSpinner />}>
  <AdminDashboard />
</Suspense>
```

### Styling Conventions

**Tailwind CSS:**
```typescript
// Use Tailwind utility classes
<div className="flex items-center justify-between p-4 bg-white rounded-lg shadow-md">
  <h2 className="text-xl font-semibold text-gray-900">Title</h2>
</div>

// Use tailwind-merge for conditional classes
import { cn } from '@/lib/utils';

<Button className={cn(
  "base-classes",
  isActive && "active-classes",
  variant === "primary" && "primary-classes"
)} />
```

**The look is Street Sign (US-161):** green `brand-*`, ink, white and Overpass, no
gradients. Read `docs/design/STREET_SIGN.md` before styling anything. Components
an agent's public page uses must keep the ordinary names (`blue-600`, not
`brand-600`): `styles/classic-look.css` turns those back to the old colours for
every agent whose theme is not `street-sign`, and that file is frozen.
`npm run check:look` fails CI on either mistake.

**CSS Variables:**
```css
/* Defined in index.css */
/* Access via Tailwind or raw CSS */
.custom-element {
  background: hsl(var(--primary));
  color: hsl(var(--primary-foreground));
}
```

**Theming:**
- HSL color system for easy theme switching
- Colors defined as CSS variables
- Dark mode support via `class` strategy

### Component Patterns

**Radix UI Components:**
```typescript
// Import primitives from Radix
import * as Dialog from '@radix-ui/react-dialog';

// Compose and style with Tailwind
export const Modal = ({ children, open, onOpenChange }) => (
  <Dialog.Root open={open} onOpenChange={onOpenChange}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 bg-black/50" />
      <Dialog.Content className="fixed top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2">
        {children}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
);
```

**Error Boundaries:**
```typescript
// Wrap lazy components in error boundaries
<LazyLoadErrorBoundary>
  <Suspense fallback={<LoadingSpinner />}>
    <LazyComponent />
  </Suspense>
</LazyLoadErrorBoundary>
```

### Data Fetching

**TanStack Query:**
```typescript
// Use Query for GET operations
const { data, isLoading, error } = useQuery({
  queryKey: ['profile', userId],
  queryFn: async () => {
    const { data, error } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .single();

    if (error) throw error;
    return data;
  },
});

// Use Mutation for POST/PUT/DELETE
const mutation = useMutation({
  mutationFn: async (newListing) => {
    const { data, error } = await supabase
      .from('listings')
      .insert(newListing);

    if (error) throw error;
    return data;
  },
  onSuccess: () => {
    queryClient.invalidateQueries({ queryKey: ['listings'] });
  },
});
```

**Supabase Client:**
```typescript
// Always handle errors
const { data, error } = await supabase
  .from('table_name')
  .select('*');

if (error) {
  errorHandler.captureException(error, { action: 'fetch_data' });
  throw error;
}

// Use type-safe queries
import type { Database } from '@/integrations/supabase/types';

const { data } = await supabase
  .from('listings')
  .select('id, title, price, status')
  .eq('user_id', userId)
  .order('created_at', { ascending: false });
```

### Error Handling

**Use errorHandler:**
```typescript
import { errorHandler } from '@/lib/errorHandler';

try {
  await riskyOperation();
} catch (error) {
  errorHandler.captureException(error as Error, {
    action: 'update_profile',
    component: 'ProfileSettings',
    userId: user.id,
  });

  // Show user-friendly message
  toast.error('Failed to update profile. Please try again.');
}
```

### File Naming

- **Components**: PascalCase (e.g., `UserProfile.tsx`, `LeadCard.tsx`)
- **Hooks**: camelCase with `use` prefix (e.g., `useListings.ts`)
- **Utilities**: camelCase (e.g., `formatDate.ts`, `validateEmail.ts`)
- **Types**: camelCase (e.g., `user.ts`, `listing.ts`)
- **Stores**: camelCase with `use` prefix (e.g., `useAuthStore.ts`)

---

## Database Schema

### `src/integrations/supabase/types.ts` is authoritative

The `public` schema has **over 150 tables**. Do not guess a table or column name from
this document, from a table's name, or from what a feature "should" have — read
`src/integrations/supabase/types.ts`, which is generated from the applied
schema and covers all of them.

This matters more than it sounds. An earlier version of this section described a
`blog_posts` table that has never existed (the real one is `articles`), and the
`gdpr-export` edge function duly queried `blog_posts`. The result was coalesced
with `|| []`, so the export did not fail — it silently returned zero articles on
every subject access request. Getting this section wrong propagates.

**Keeping types in sync:**

```bash
npm run types:generate   # regenerate types.ts from a live database
npm run types:check      # fail if types.ts has drifted from the schema
npm run verify:schema    # apply the migrations to a real Postgres and interrogate the result
npm run verify:migrations # structural lint of the migration files (no database needed)
```

`types:generate` reads the schema over `psql` rather than
`supabase gen types typescript`, which needs Docker that CI and sandboxes lack.
`verify:schema` is what catches the defects `tsc`, the unit tests and the build
all miss: a trigger naming a column that does not exist, a table the app queries
that no migration creates, an RPC called under the wrong name, an RLS policy
that grants far more than it appears to. It runs in CI against a real Postgres —
see `.github/workflows/verify-backend.yml` and `scripts/README-types-generation.md`.

### The tables you will touch most

Columns below are the real ones as of 2026-08. Everything is `uuid`/`text`
unless noted.

**profiles** — one row per agent, keyed by `auth.users.id`. ~45 columns.
```
id (PK, = auth.users.id), username (unique, NOT NULL), full_name, bio, avatar_url, theme
title, license_number, license_state, brokerage_name, brokerage_logo, years_experience (int)
specialties / certifications / service_cities / service_zip_codes (jsonb)
phone, sms_enabled (bool), email_display, calendly_url, zapier_webhook_url
instagram_url, facebook_url, linkedin_url, tiktok_url, youtube_url, zillow_url,
  realtor_com_url, website_url
seo_title, seo_description, og_image, custom_css, custom_domain, is_published (bool)
view_count / lead_count / link_click_count (int, denormalised counters)
created_at, updated_at
```
`anon` and `authenticated` hold SELECT on the public columns only (US-073,
US-235); zapier_webhook_url, notification_preferences, custom_domain,
custom_css, referred_by, signup_source, onboarding_completed_at, updated_at and
the counters are private. Column grants are not row-aware, so the owner reads
their full row through `get_own_profile()` (`fetchOwnProfile` in
`src/lib/ownProfile.ts`) — `.select('*')` on profiles, or a bare `.select()`
after an update, is refused for every browser caller.
A username that is also a page on the site is refused (US-710): the words are
`RESERVED_USERNAMES` in `src/lib/usernameValidation.ts` and
`is_reserved_username()` in the database, and a test holds both to the routes. A
new one-segment page needs both.

**listings** — properties. Note `price` is **text**, not numeric, and there is
no `title` or `images` column.
```
id, user_id (NOT NULL), address (NOT NULL), city (NOT NULL), price (text, NOT NULL)
beds, baths, sqft (int, GENERATED — never write them)
bedrooms / bathrooms (numeric), square_feet (int), lot_size_acres (numeric)
image (single, legacy), photos (jsonb, the real gallery), virtual_tour_url
status ('active' | 'sold' | 'pending'), property_type, description, mls_number
listed_date, sold_date (date), days_on_market (int), is_featured (bool), sort_order (int)
created_at, updated_at
```
Turn `price` into a number, a sort order, a total or display text only through
`src/lib/listingPrice.ts` (US-714), never by stripping characters. It reads what
`parse_listing_price()` reads; `src/lib/listingPrice.cases.json` holds the two
together. Structured data takes `exactListingPrice()`: no price for a range.

**leads** — captured leads. The type column is `lead_type`, **not** `type`; a
trigger referencing `NEW.type` once aborted every insert.
```
id, user_id (NOT NULL), lead_type (NOT NULL), name (NOT NULL)
encrypted_email, encrypted_phone   -- the ONLY copy; plaintext email/phone columns were dropped (US-086)
email_hash                         -- keyed HMAC of lower(email) for duplicate lookup (US-220)
message, notes, status, source, form_data (jsonb)
assigned_to, listing_id, price_range, timeline, property_address, preapproved (bool)
first_responded_at, contacted_at, closed_at
referrer_url, utm_source, utm_medium, utm_campaign, device
created_at, updated_at
```
`anon`/`authenticated` hold SELECT on every column **except** `encrypted_email`
/ `encrypted_phone` (US-254): select `LEAD_COLUMNS` (`src/lib/leadColumns.ts`),
never `*` or a bare `.select()` after a write, and decrypt by lead id through
pii-crypto, which applies the lead allowance. While the ciphertext was readable
an agent could copy a locked lead's into a contact and decrypt it there.

**links** — the link-in-bio rows.
```
id, user_id (NOT NULL), title (NOT NULL), url (NOT NULL), icon
position (int, NOT NULL), is_active (bool), click_count (int)
created_at, updated_at
```
`click_count` is written **only** through `increment_link_clicks(link_id)`, a
`SECURITY DEFINER` function. There is deliberately no UPDATE policy on `links`
for anonymous visitors — the one that used to exist let any visitor rewrite any
profile's link targets. Do not add one back.

**contacts** — the agent's client sphere (past clients, active buyers/sellers,
referral partners). Email and phone are ciphertext, like `leads`; decrypt with
pii-crypto's `decrypt_contacts` op (`decryptContactDetails` in `src/lib/pii.ts`).
```
id, user_id (NOT NULL), lead_id (the FIRST lead; all of them are in contact_leads), first_name (NOT NULL), last_name
encrypted_email, encrypted_phone, relationship (NOT NULL, checked list), preferred_contact
address, city, state, zip_code, occupation, employer, referred_by, source
referred_by_contact_id (another of the agent's own contacts, US-724; referred_by text is kept)
household (jsonb array of {name, relation, notes}), interests / tags (text[]), notes
touch_frequency_days (int; NULL = the default for the relationship), touch_never (bool)
last_contacted_at, next_touch_at / touch_spread_from (trigger-derived; do not write)
created_at, updated_at
```
A client with no `touch_frequency_days` follows **contact_touch_defaults** (one row
per agent and relationship the agent changed; no row means
`suggested_touch_days()`, NULL `days` means never), and `touch_never` is the
agent's "never" (US-717). `touch_spread_from` spreads first dates over one
interval for an import, a changed default and everyone who was there before.
Spreadsheet imports go through the `import-contacts` edge function and
`import_contacts()` (US-700), which skips people already there and applies the
plan limit itself: the contacts limit trigger does not meter the service role.
The export (`src/lib/contactExport.ts`, US-722) starts with the import template's
columns, so a new import column goes in both. Search by email or phone asks
pii-crypto for a whole value only (`useContactLookup`).
Two records of one person are merged only by `merge_contacts(p_keep_id,
p_remove_id, p_take)` (US-681, `useMergeContacts`), which carries an opt-out to
the address kept. A new table that references `contacts` must be moved there;
`verify:schema` fails until it is.
Read a whole list with `readAllRows()` (`src/lib/readAllRows.ts`, US-713): the
API returns at most 1,000 rows per request and does not say there were more.
**contact_leads** — every enquiry of every client (US-715): many leads to a
client, one client to a lead for each agent (an owner and the teammate a lead is
assigned to may each have their own). Read this, not `contacts.lead_id`, to ask
which client a lead is; writing `contacts.lead_id` links the lead by trigger.
Unlink only through `unlink_client_enquiry()` (US-743), which also takes back the
appointments and last contact the link brought.
Never link by guess: `useLeadClient` asks the agent.
**contact_key_dates** — birthdays, anniversaries, closing/move-in dates, parties.
`event_date` is a `date`; when `year_known` is false its year is a placeholder
(2000). Upcoming dates are computed client-side by `src/lib/keyDates.ts`.
**contact_interactions** — the touch log. An insert (any kind but `note`)
moves `contacts.last_contacted_at` forward via trigger. So does a call, text,
email or meeting logged on a linked enquiry (US-716, `lead_activity_is_touch()`):
the agent's own, never a note, what the visitor sent or notify-lead's email.
Deleting the entry goes back to `latest_contact_touch()`. A new way to log being
in touch must land in one of those two logs. Links to a client's phone or email
in the dashboard are `TouchLink`, which logs the tap and offers Undo.

**deals** — one buyer or seller an agent is working with (US-704). Private to
its owner: no `anon` grant, no team policy. Prices and commission are `numeric`.
```
id, user_id (NOT NULL), contact_id / lead_id / listing_id (all ON DELETE SET NULL)
side ('buy' | 'sell', fixed once set), stage (checked against the side's list), stage_changed_at
status ('open' | 'won' | 'lost'), lost_reason, actual_close_date, final_price
property_address, expected_price, expected_close_date, notes
commission_type ('percent' | 'flat') + commission_value   -- percent is 2.5 for 2.5%
created_at, updated_at
```
The stage lists are the `deals_stage_for_side` CHECK and `DEAL_STAGES` in
`src/lib/deals.ts`; a test holds the two together. The trigger
`deals_before_write` refuses a contact, lead or listing of another agent.
What a buyer wants is `criteria_*` on the buy-side deal (price limits, minimum
beds and baths, `criteria_property_types`, `criteria_areas` as cities or zips;
NULL means any). Whether a listing suits a buyer is decided only by
`listing_buyer_matches(p_listing_id, p_deal_id)` (US-708): the caller's own open
buyers with a client, `active` non-sample listings, one row per client.
`is_match = false` means something could not be compared (`listings.price` that
`parse_listing_price` cannot read, or a fact never filled in); `reason` says
what. Never count or email those rows as matches.
**deal_stage_history** is written only by trigger and is read-only to its owner.
A lead has at most one contact per agent (`contact_leads`, US-715); make a
client from a lead through `useLeadClient`, which handles that collision.
Close and reopen a deal only through `close_deal()` / `reopen_deal()` (US-707,
`useCloseDeal`): one transaction that also writes the past client, the
`home_anniversary` key date (`contact_key_dates.deal_id`), the sold listing
(sell side only) and the review task. Calling `close_deal` on a closed deal
corrects it and adds nothing. `before_close` is what reopening restores.

**listing_private_prices** — a final sale price the agent hides (US-747). A row
means hidden: while the listing is sold, `listings.price` is `''` and the number
is only here, readable by its owner. Visitors read `listings` directly, so never
copy it back onto the row or into anything public. Written by
`set_listing_price_private()`, `close_deal(p_show_price)` and the trigger
`keep_sale_price_private`; `useListings` puts the price back for the dashboard
and sets `price_private`.
**lead_activities** holds tasks for deals too: such a row has `deal_id` and a
NULL `lead_id`, and only the deal's owner sees it. `deal_task` names an automatic
one (`review_request`, one per deal, replaced or removed by a correction or a
reopen) and is NULL on a task the agent added with `add_deal_task()` (US-718),
which closing and reopening never touch. Finish either with
`complete_deal_task()`.

**appointments** — showings, consultations, closings (US-725). Private to the
agent, like deals: `notes` holds lockbox and door codes and must never go in an
email or a calendar entry. Can point at the agent's own contact, lead, deal and
listing (`appointments_before_write` refuses anyone else's; all SET NULL).
```
id, user_id, contact_id, lead_id, deal_id, listing_id
kind (checked: APPOINTMENT_KINDS in _shared/appointments.ts), starts_at, ends_at
location, notes, status ('scheduled' | 'completed' | 'cancelled' | 'no_show')
sequence (the calendar entry's version, trigger-maintained; do not write)
```
Setting `status = 'completed'` logs one `meeting` on the client (or on the lead,
if they are not a client) by trigger, and moving it back removes it: never log
that meeting from the app. Shown in the agent's zone through
`useAppointmentZone`; `useAppointments` answers null on a database without it.
The calendar entry is `appointmentEvent()` + `buildIcs()` (`_shared/calendar.ts`,
which open houses use too): UID = the row id, SEQUENCE = `sequence`. The morning
email lists the day's (US-726) without the place, which can hold a door code.
The client is emailed only when the agent ticks it (US-727), by the
`appointment-email` function: it takes an id, writes every word itself, never
reads `notes`, and sends as `transactional` / `appointment` under the key
`appointment:<id>:<sequence>:<contact or lead id>`, which
`begin_client_email_send()` checks against the appointment. Its .ics is the only
attachment `sendClientEmail()` can carry.

**open_houses** — per listing: `starts_at`, `ends_at`, `status`
('scheduled' | 'completed' | 'cancelled'), `is_public`, `public_notes`,
`private_notes`. There is deliberately **no public SELECT policy**:
`private_notes` holds lockbox codes. Visitors read through
`list_public_open_houses(_user_id)` and `get_public_open_house(_open_house_id)`.
Kiosk sign-ins are leads (`lead_type = 'open_house'`, `leads.open_house_id`)
submitted through `submit-lead`, which refuses them from 12 hours after `ends_at`
(US-661, `_shared/open-house-sign-in.ts`). `listings.open_house_date` /
`open_house_end_date` are superseded and no longer written.
A sign-in taken without a signal waits on the tablet (US-719,
`src/lib/openHouseSignInQueue.ts`) and is judged by when the guest signed in:
`held_ms`, at most 72 hours, so the link still closes for good at end + 12h + 72h.
`submission_id` makes the lead's own id, so a resend can never add a second lead.
The flyer and sign (US-720) print from `/dashboard/open-houses/:id/print`, which
names its columns and never selects `private_notes`. Listing cards say when the
next one is through `useOpenHouseBadges`, public open houses only.

**workflows** — follow-up sequences (US-705). `nodes` / `edges` (jsonb) hold one
trigger and a straight line of steps; what may be in them, the words a message
can fill in and whether it can run are
`supabase/functions/_shared/workflow-definition.ts`, shared by the dashboard,
the hourly job and the tests. Triggers: `lead_created`, `deal_stage_changed`.
Steps: email, wait, task, change the lead. There are no conditions, webhooks,
texts or manual runs.
**workflow_executions** — one run per lead, or per deal and stage, ever
(`trigger_key`). Started only by triggers on `leads` and `deals`, which swallow
their own errors: they must never cost an enquiry. Read-only to the owner, who
stops one with `stop_workflow_run()`. `stop_reason` is worded by `STOP_REASONS`,
or for a refused email by the refusal itself. `workflow_execution_queue` holds a
run's one waiting step, service role only.
The hourly job (`scheduled-maintenance/workflows.ts`) takes a step with
`claim_workflow_step()` (SKIP LOCKED plus a ten-minute lease) and answers with
`finish_workflow_step()`. A step must be harmless to repeat: give its email or
row the run-and-step key. A step tried four times, or more than 72 hours late,
ends its run. Edits apply to steps not reached yet; switching off stops every
run and switching on enrols nobody.
**workflow_templates** — the four ready-made ones (US-706), seeded by migration
`20261222000706`; an agent gets a copy, switched off. The emails go to real
clients in the agent's name: `workflow-templates.test.ts` reads the migration
and holds the copy to that. Add a placeholder only with words to fall back on.

**activation_events** — one row per agent per step (`signed_up`,
`onboarding_completed`, `profile_published`, `first_listing`,
`first_link_copied`, `first_lead`), for the funnel at `/admin/activation`
(US-701). Written by triggers that swallow their own errors, and by
`record_first_link_copied()`; the browser cannot read or write it. Read it
through `activation_funnel()` (admins). `occurred_at` is NULL when a backfilled
step is proven but its time is not. Sample listings and leads do not count.

**activation_nudges** — the claim for the setup emails scheduled-maintenance
sends new agents (US-702): at most two, days 3 and 7 after signup, never to an
agent older than 14 days, off unless `ACTIVATION_NUDGES_ENABLED` is `true`, and
only to an agent with `profiles.setup_tips_agreed_at` (US-745), which signup and
`set_setup_tips()` write and nothing may assume. The
step named comes from `_shared/profile-completion.ts`, which the dashboard
checklist uses too; a new step there needs words in `STEP_WORDS`, and a fact that
may not be readable yet is `null`, which leaves its step out (US-723). Rules in
`scheduled-maintenance/nudges.ts`.

**instagram_bio_email_\* / listing_email_\*** — people who gave a free tool their
address, and the emails they were sent. Follow-ups go out only from
scheduled-maintenance (`drips.ts`, US-126), on once `COMPANY_POSTAL_ADDRESS` is
set: a series starts within 3 days of using the tool or never, one a day, one
series per address, claimed on the `_sequences` row before the send. A visitor
can insert a capture with any values, so only a `_sequences` row (service role)
proves a first email went.

**client_email_settings / _consents / _optouts / _sends** — email to a client in
the agent's name (US-703). Anything that sends one calls `sendClientEmail()` in
`supabase/functions/_shared/client-email.ts` (`checkClientEmail()` to ask first);
never call Resend directly. The rules (lock, suppression, opt-out, consent,
postal address, plan quota, one key one email) are `begin_client_email_send()`.
People are matched by the keyed email hash. The agent reads the last three and
writes none; the hashes are not browser-readable. Consent is never backfilled or
assumed, and the words agreed to live in `_shared/email-consent.ts`, where a
published version is never edited.
Sending a listing to its matching buyers is the `send-listing` function (US-709):
it recomputes the matches as the agent, only `is_match` rows are sendable, and
the listing must be active on a published page. With purpose `listing_match` the
key must be `listing:<listing id>:<contact id>`, and one address gets one listing
once whichever client record it is on (`same_address`, 20261222000709).

**teams / team_members** — an agent is on one team (US-420), and an owner is on
the team they own. A trigger on both tables settles it (`assert_no_other_team`); a
pending invitation (`accepted_at` NULL) does not count, and agents on two from
before the rule keep both.

**articles** — the blog. This is the table; `blog_posts` does not exist.
```
id, title (NOT NULL), slug (NOT NULL), content (NOT NULL), excerpt
featured_image_url, author_id, status, category, tags (text[])
seo_title, seo_description, seo_keywords (text[]), view_count (int)
published_at, created_at, updated_at
generated_from_suggestion_id, keyword_id
```

**user_roles** — RBAC. `role` is the `app_role` enum, not text; check it with
`has_role(auth.uid(), 'admin'::app_role)`.
```
id, user_id (NOT NULL), role (app_role enum, NOT NULL)
```

The other tables cluster into: SEO tooling (`seo_*`, ~40 tables), search
console integrations (`gsc_*`, `ga4_*`, `bing_*`, `yandex_*`), billing
(`subscriptions`, `user_subscriptions`, `invoices`, `stripe_*`, `feature_*`),
auth and security (`mfa_*`, `sso_*`, `login_attempts`, `user_sessions`,
`audit_logs`), workflows (`workflow_*`), teams (`teams`, `team_members`), and
the free tools (`instagram_bio_*`, `listing_*`).

### Database Patterns

**Row Level Security (RLS):**
- RLS is enabled on every table in `public`, enforced by `verify:schema`.
- Enabling RLS is not the same as scoping it. Supabase grants `ALL` on public
  tables to `anon` and `authenticated`, and the anon key ships in the frontend
  bundle, so a policy written `FOR ALL USING (true)` with no `TO` clause grants
  the world — Postgres defaults an omitted `TO` to `TO PUBLIC`. Sixteen policies
  were written that way; see migration `20260806000001`.
- A policy meant for the backend must say `TO service_role` explicitly.
- `verify:schema` fails on any unconditional policy reaching
  `anon`/`authenticated` that is not declared in `PUBLIC_BY_DESIGN`.
- A visitor policy on content that belongs to an agent's page (listings, links,
  testimonials) also requires the owning profile to be published
  (`EXISTS … p.is_published IS TRUE`), and a SECURITY DEFINER function serving
  such content applies the same check, with the owner exempt (US-308). A new
  public table or RPC for the page must do the same.

**SECURITY DEFINER functions:**
- Must pin `SET search_path = public, extensions, pg_temp`. Without it the
  caller controls how unqualified names resolve inside a function running with
  owner privileges — a temp table can shadow a real one. Enforced by
  `verify:schema`; `extensions` is where pgcrypto lives, `pg_temp` is named last
  so it is searched last rather than first.
- Are **not executable by `anon`/`authenticated`** unless listed in
  `DEFINER_CALLABLE` in `scripts/verify-schema.mjs` (US-213). Supabase grants
  EXECUTE on every new public function to both roles, so a migration that adds
  one must `REVOKE EXECUTE … FROM PUBLIC, anon, authenticated` and
  `GRANT … TO service_role`, or add it to that list with the reason it is safe.
  A function the browser calls with a user id argument must start with
  `PERFORM public.assert_caller_is(p_user_id)` (or `assert_caller_is_admin()`).
  Before this, `request_account_deletion` let anyone delete any account.

**Plan limits (20260923000002):**
- `get_user_plan()` is the one authority for what an agent's plan allows
  (it applies the cancellation and failed-payment grace rules).
  `plan_limit(user, key)` and `plan_usage(user, key)` answer from it; the flat
  `subscriptions` table is a copy for admin screens, not an authority.
- Enforced by BEFORE triggers on `listings` (active vs. sold buckets), `links`,
  `testimonials`, `contacts` and `open_houses` (per calendar month), and by RLS
  on `analytics_views` / `analytics_events` (history window). Only the owner's
  own writes are metered; anon (a visitor's review) and service role pass.
- A refusal is `check_violation` with DETAIL `plan_limit:<key>` and a message
  written for the agent; `planLimitKeyFromError` in `src/lib/planLimits.ts`
  recognises it.
- `leads_per_month`: a visitor's enquiry is never refused. Leads past the
  monthly allowance are stored but **locked** (20260923000003):
  `locked_lead_ids()` is asked by pii-crypto (returns no email/phone,
  `locked: true`), notify-lead (email without contact details) and submit-lead
  (no Zapier hand-off). The dashboard blurs them (`LockedLeadDetails`).
  Upgrading unlocks every locked lead at once.
- Metered monthly quotas (`*_per_month` in `feature_usage`) are charged at the
  moment of use by `consume_plan_quota(user, key, n)` — service role only, a
  negative `n` refunds. Wired: AI listing descriptions (signed-in callers of
  generate-listing-description). Client email (`emails_per_month`, charged
  inside `begin_client_email_send`, so a caller must not charge it again).
  Workflow email steps go through it. The quotas for market
  reports, CMA reports, virtual staging, video tours and SMS exist; those
  features do not yet — a new one must call `consume_plan_quota` before doing
  the work.
- Also enforced by trigger: active `workflows` (on switching one on) and
  `profiles.custom_domain` (plan feature `customDomain`).
- The frontend reads everything through `get_plan_usage()` (`usePlanUsage`).
  A new limit needs: a key in `subscription_plans.limits`, a branch in
  `plan_usage`, a trigger, an entry in `LIMIT_META`, and the matching number
  in `src/config/pricing-plans.ts` (a test holds the two together).

**Soft deletes:**
- Effectively unused: exactly one table carries `deleted_at`. There is no
  `usesSoftDelete` hook, despite what this document used to claim.

**Timestamps:**
- Most tables have `created_at`; 10 do not, so do not assume it.
- Many have `updated_at` maintained by a trigger. A trigger for a column the
  table lacks aborts every UPDATE — this happened to `seo_monitoring_schedules`.

**Foreign keys:**
- Enforced, with `ON DELETE CASCADE` where appropriate.

**Migrations:**
- `supabase/migrations/` applies to an empty database in filename order, in one
  pass, with `ON_ERROR_STOP=1`. It used to fail in ten places (duplicate
  timestamp prefixes, files indexing columns a later migration adds) and CI
  worked around it with three passes; US-060 replaced the 89 non-order-independent
  files with a squashed baseline. `.github/workflows/verify-backend.yml` now
  fails rather than converging on a later pass, so a migration that is not
  order-independent is caught immediately.

---

## Common Tasks

### Adding a New Page

1. **Create page component:**
   ```typescript
   // src/pages/MyNewPage.tsx
   export const MyNewPage = () => {
     return <div>My New Page</div>;
   };

   export default MyNewPage;
   ```

2. **Add lazy import in App.tsx:**
   ```typescript
   const MyNewPage = lazy(() => import('./pages/MyNewPage'));
   ```

3. **Add route:**
   ```typescript
   <Route path="/my-new-page" element={<MyNewPage />} />
   ```

### Adding a New Component

1. **Create component file:**
   ```typescript
   // src/components/features/MyComponent.tsx
   interface MyComponentProps {
     title: string;
   }

   export const MyComponent = ({ title }: MyComponentProps) => {
     return <div>{title}</div>;
   };
   ```

2. **Use in pages:**
   ```typescript
   import { MyComponent } from '@/components/features/MyComponent';
   ```

### Adding a New Hook

1. **Create hook file:**
   ```typescript
   // src/hooks/useMyFeature.ts
   export const useMyFeature = (param: string) => {
     const [state, setState] = useState(null);

     useEffect(() => {
       // Logic here
     }, [param]);

     return { state };
   };
   ```

2. **Use in components:**
   ```typescript
   import { useMyFeature } from '@/hooks/useMyFeature';

   const { state } = useMyFeature('value');
   ```

### Adding Database Migration

1. **Create migration file:**
   ```bash
   # supabase/migrations/YYYYMMDD_description.sql
   ```

2. **Write SQL:**
   ```sql
   CREATE TABLE IF NOT EXISTS my_table (
     id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     user_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
     created_at TIMESTAMPTZ DEFAULT NOW()
   );

   -- Enable RLS
   ALTER TABLE my_table ENABLE ROW LEVEL SECURITY;

   -- Add policies
   CREATE POLICY "Users can read own data"
     ON my_table FOR SELECT
     USING (auth.uid() = user_id);
   ```

3. **Update TypeScript types:**
   - Regenerate types from Supabase dashboard or CLI
   - Update `src/types/database.ts`

### Adding Edge Function

1. **Create function directory:**
   ```bash
   mkdir supabase/functions/my-function
   ```

2. **Create index.ts:**
   ```typescript
   // supabase/functions/my-function/index.ts
   import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
   import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

   serve(async (req) => {
     const supabase = createClient(
       Deno.env.get('SUPABASE_URL')!,
       Deno.env.get('SUPABASE_ANON_KEY')!
     );

     // Function logic here

     return new Response(JSON.stringify({ success: true }), {
       headers: { 'Content-Type': 'application/json' },
     });
   });
   ```

3. **Deploy:**
   ```bash
   supabase functions deploy my-function
   ```

   The deployment path is documented in `docs/deploy/edge-functions.md`:
   `functions.agentbio.net` is the Coolify application built from the root
   `Dockerfile`, running `edge-functions-server.ts`, which serves every
   directory under `supabase/functions/` (US-122 deleted it; US-199 restored
   it, because it is what production runs). `supabase functions deploy`
   targets the self-hosted edge runtime, which nothing public routes to.

---

## Security Considerations

### Authentication

- **Never store passwords** - Use Supabase Auth
- **Validate JWT tokens** on the backend (automatic with Supabase)
- **Implement RLS** on all tables
- **Use HTTPS only** in production

### Input Validation

- **Validate on client and server**
- **Use Zod schemas** for type-safe validation
- **Sanitize user input** before rendering (use DOMPurify)
- **Parameterized queries** (Supabase handles this)

### XSS Prevention

```typescript
import DOMPurify from 'dompurify';

// Sanitize HTML content
const cleanHTML = DOMPurify.sanitize(userInput);
```

### CSRF Protection

- Supabase Auth handles CSRF tokens
- Use proper CORS settings on Edge Functions

### Environment Variables

- **Never commit `.env.local`**
- **Prefix with VITE_** for client-side variables
- **Validate required env vars** at startup (see `client.ts`)

### Content Security Policy

- Configured in `vite.config.ts` for dev
- Set proper CSP headers in production (Cloudflare Pages)

---

## Performance Guidelines

### Code Splitting

- **Lazy load routes** (see App.tsx)
- **Lazy load heavy components** (3D graphics, charts)
- **Use dynamic imports** for large libraries

### Image Optimization

- **Use WebP format** when possible
- **Implement lazy loading** with `loading="lazy"`
- **Compress images** before upload

### Caching Strategy

**TanStack Query:**
```typescript
useQuery({
  queryKey: ['data', id],
  queryFn: fetchData,
  staleTime: 5 * 60 * 1000, // 5 minutes
  cacheTime: 10 * 60 * 1000, // 10 minutes
});
```

**Service Worker:**
- PWA caching via `workbox-window`
- Offline-first for critical resources

### Bundle Size

- **Monitor bundle size** with `npm run build`
- **Avoid large dependencies** without tree-shaking
- **Use `iife` format** for better compatibility (see vite.config.ts)

### Database Queries

- **Select only needed columns**: `.select('id, title')` not `.select('*')`
- **Use indexes** on frequently queried columns
- **Paginate large result sets**
- **Avoid N+1 queries** - use joins or batch fetching

---

## Testing Strategy

### Current State

- **Vitest**: ~1,000 unit/component tests (`npm run test:run`), including
  edge-function logic that has been extracted from Deno globals
  (`supabase/functions/**/*.test.ts`) and Pages Functions (`functions/**`)
- **verify:schema** against a real Postgres, **Playwright** e2e, security and
  a11y suites, a route-weight budget — all run in CI
- **knip** (`npm run knip`) fails CI on a file nothing reaches or an unused
  package. Wire it up or delete it; `knip.jsonc` lists what is kept unused on
  purpose, and why

### Recommended Testing Approach

**Unit Tests:**
- Test utilities and pure functions
- Use Vitest (fast, Vite-native)

**Component Tests:**
- Test UI components in isolation
- Use Testing Library

**Integration Tests:**
- Test user flows
- Mock Supabase client

**E2E Tests:**
- Test critical paths (auth, lead capture, listing creation)
- Use Playwright or Cypress

---

## Recent Improvements (2025-2026)

### Security Enhancements

**Secure Logger (`src/lib/logger.ts`):**
- Environment-aware logging that prevents sensitive data exposure in production
- Automatic redaction of passwords, tokens, API keys, and other sensitive data
- Truncated user IDs for privacy
- Stack traces hidden in production mode

```typescript
import { logger } from '@/lib/logger';

// Use instead of console.log
logger.info('User logged in', { userId: user.id });
logger.error('Operation failed', error, { action: 'update_profile' });
logger.authEvent('login_success', user.id);
```

**IDOR Protection:**
- All database queries validate user ownership
- Row Level Security (RLS) enforced on all tables
- Input sanitization with DOMPurify

**Login Security (`src/hooks/useLoginSecurity.ts`):**
- Brute force protection with login throttling
- Device fingerprinting for session tracking
- Failed login attempt tracking

### Mobile Optimization

**PWA Features:**
- 44px minimum touch targets for iOS compliance

**Mobile Components (`src/components/mobile/`):**
- `MobileNav` with responsive navigation
- Mobile-optimized form inputs with proper `inputMode`

### Error Handling Patterns

**Preferred Pattern:**
```typescript
import { errorHandler } from '@/lib/errorHandler';
import { logger } from '@/lib/logger';

try {
  await riskyOperation();
} catch (error) {
  // For errors that need tracking/monitoring
  errorHandler.captureException(error as Error, {
    action: 'operation_name',
    component: 'ComponentName',
  });

  // For debug logging
  logger.error('Operation failed', error);

  // User feedback
  toast.error('Something went wrong. Please try again.');
}
```

---

## Key Files to Reference

### Configuration

- `vite.config.ts` - Build configuration
- `tsconfig.json` - TypeScript configuration
- `tailwind.config.ts` - Tailwind/theming configuration
- `.env.example` - Environment variables template

### Core Application

- `src/App.tsx` - Main routing and app structure
- `src/main.tsx` - Application entry point
- `src/index.css` - Global styles and CSS variables

### Authentication & State

- `src/stores/useAuthStore.ts` - Global auth state
- `src/integrations/supabase/client.ts` - Supabase client
- `src/lib/errorHandler.ts` - Error handling utility

### Types

- `src/types/database.ts` - Database schema types
- `src/integrations/supabase/types.ts` - Auto-generated Supabase types

### Security & Logging

- `src/lib/logger.ts` - Secure logger with auto-redaction
- `src/lib/errorHandler.ts` - Centralized error handling
- `src/hooks/useLoginSecurity.ts` - Login throttling and protection

### Mobile & PWA

- `src/components/mobile/MobileNav.tsx` - Mobile navigation

---

## Documentation References

### External Docs

- [React Documentation](https://react.dev/)
- [TypeScript Handbook](https://www.typescriptlang.org/docs/)
- [Vite Guide](https://vitejs.dev/guide/)
- [Tailwind CSS Docs](https://tailwindcss.com/docs)
- [Radix UI Primitives](https://www.radix-ui.com/primitives)
- [TanStack Query](https://tanstack.com/query/latest)
- [Supabase Documentation](https://supabase.com/docs)
- [Zustand](https://zustand-demo.pmnd.rs/)

### Internal Docs

Six files stay in the root — `README.md`, `CLAUDE.md`, `CONTRIBUTING.md`,
`SECURITY.md`, `CODE_OF_CONDUCT.md` and `LICENSE`. Everything else moved under
`docs/` in US-121, when the root held 121 markdown files:

| Directory | Holds | Examples |
| --- | --- | --- |
| `docs/setup/` | Getting a working environment, and per-integration setup | `GETTING_STARTED.md`, `AUTH_SETUP_DOCUMENTATION.md`, `OAUTH_SELF_HOSTED_GUIDE.md` |
| `docs/deploy/` | Shipping it — Cloudflare, Coolify, edge functions, monitoring | `CLOUDFLARE_DEPLOYMENT.md`, `EDGE_FUNCTIONS_DEPLOYMENT.md`, `MONITORING.md` |
| `docs/architecture/` | How it is built | `FRONTEND_ARCHITECTURE.md`, `API_DOCUMENTATION.md`, `PERFORMANCE_OPTIMIZATIONS.md` |
| `docs/product/` | What it is meant to do | `PRD.md`, `FEATURES_README.md`, `USER_JOURNEY_MAP.md` |
| `docs/seo/` | The SEO programme | `SEO_SYSTEM_OVERVIEW.md`, `INTERNAL_LINKING_STRATEGY.md` |
| `docs/reviews/` | Audits and code reviews, dated | `CODE_REVIEW_2026-08.md`, `SECURITY_AUDIT_COMPREHENSIVE.md` |
| `docs/archive/` | Point-in-time status notes, migration write-ups and sprint summaries kept for history | `SPRINT_*_IMPLEMENTATION_SUMMARY.md`, `SESSION_SUMMARY.md` |

`docs/archive/` is history, not guidance: it records what was true on a
particular day. Do not treat anything in it as current.

`prd.json` and `progress.txt` stay in the root, because the loop that drives the
work reads them there.

---

## Working with This Codebase

### As an AI Assistant

When working with this codebase, you should:

1. **Understand the Context**: This is a production real estate SaaS platform with real users
2. **Follow Conventions**: Adhere to the patterns established in existing code
3. **Type Safety First**: Always use TypeScript properly, no `any` types
4. **Think Performance**: Code-split, lazy-load, and optimize queries
5. **Security Conscious**: Validate inputs, use RLS, follow security best practices
6. **Mobile-First**: Consider mobile UX in all UI changes
7. **Accessibility**: Use semantic HTML and ARIA attributes appropriately
8. **Error Handling**: Always handle errors gracefully with user-friendly messages
9. **Test Your Changes**: Manually test in the UI before considering complete

### Common Pitfalls to Avoid

- **Don't bypass TypeScript**: Use proper types, not `as any`
- **Don't skip error handling**: Always handle Supabase errors
- **Don't forget RLS**: All new tables need Row Level Security
- **Don't bundle everything**: Lazy load non-critical code
- **Don't ignore mobile**: Test responsive design
- **Don't commit secrets**: Check `.env.local` is in `.gitignore`
- **Don't skip migrations**: Database changes need migration files

### When in Doubt

1. Look for existing patterns in the codebase
2. Check similar components for reference
3. Refer to external documentation
4. Ask clarifying questions before implementing

---

## Maintenance

### Keeping This Document Updated

When making significant changes to the codebase:

- **Update architecture sections** if structure changes
- **Update conventions** if new patterns are adopted
- **Update tech stack** when dependencies change significantly
- **Update database schema** when tables are added/modified
- **Update common tasks** when workflows change

**Last major update:** 2026-01-01

---

## Questions or Issues?

- **Repository**: [https://github.com/dj-pearson/plain-page-link](https://github.com/dj-pearson/plain-page-link)
- **Support**: support@agentbio.net
- **Website**: [https://agentbio.net](https://agentbio.net)

---

*This document was created to help AI assistants (like Claude) understand and work effectively with the AgentBio codebase. It should be treated as a living document and updated as the project evolves.*

<!-- SELVEDGE:START -->
## Pearson Media — shared context

*Managed from the vault. Edit `14 - Resources/Shared CLAUDE Block.md` in the vault; direct edits between these markers are overwritten once a sync exists. Everything outside them is yours and is never touched.*

**The memory vault.** Portfolio-wide memory lives in the **Hermes** vault at `<your-home>\Documents\Hermes` (`C:\Users\dpearson\Documents\Hermes` on this machine; remote: https://github.com/dj-pearson/Hermes). It holds the profile, the map of all ten projects, and cross-project knowledge. Read `VAULT-INDEX.md` there when a task needs context beyond this repo. This repo's own `CLAUDE.md`, `~/.claude` memory, and skills remain authoritative for work inside it — the vault supplements them, never replaces them.

**Name the project.** Pearson Media runs ten projects on a shared stack. Never say "the app," "the repo," or "production" without naming which one. A right answer about the wrong project is a wrong answer.

**The shared stack.** React + TypeScript + Vite, Tailwind, shadcn/ui, self-hosted Supabase, Cloudflare Pages, Coolify on Contabo, Stripe. A problem solved in one repo is usually already solved for this one — check the vault before solving it twice.

**Secrets are references, never values.** Never write a password, key, or token value into a note, summary, commit, or setup doc; name where it's stored instead. Loose credential files exist under your `Documents` folder (`C:\Users\dpearson\Documents` on this machine) — never read one into a document.

**Never delete what Claude Code relies on.** Repo `CLAUDE.md` files, `~/.claude/projects/*/memory/`, `.claude/skills/`, settings. Copy from them freely; removing or stubbing them is Dj's call alone.

**Evidence only.** Verify state from the actual file or command before claiming anything is done or in place. If unsure, say so and go find out.

**UI has a craft floor.** Every model trained on the same SaaS templates, so the *default* frontend output is a recognizable handful of tells — and Tailwind + shadcn/ui puts each of them one autocomplete away. Treat the following as the category's defaults rather than as bans: the brief's own words can earn any of them, but reaching for one on a free axis means you were not deciding. Refuse **purple/blue gradients and gradient text** (emphasis comes from weight and size); **Inter or a system default as the type *choice***; a colored **`border-left`/`border-right` above 1px** on cards, list items, callouts or alerts — the single most recognizable tell; grids of **same-size icon-tile + heading + text cards** as the page structure, and **cards nested in cards**; a **1px border under a wide soft shadow** (declare elevation once — border *or* shadow); **gray text on colored surfaces** (tint secondary text from the surface hue or the foreground); **bounce/elastic easing**; **monospace as a costume** for "technical" rather than for code, data or measurement; and a **tracked uppercase eyebrow over every section**. Keep body measure at 65–75ch, tracking no tighter than -0.04em, and card radii at 12–16px.

**Check UI, don't just intend it.** `npx impeccable detect <path>` runs 60 deterministic anti-pattern rules with no install, no API key and no LLM — it works from any repo, so there is no excuse for asserting a UI is clean. Use the `/impeccable` skill (`audit`, `critique`, `polish`, `colorize`, `typeset`) for the judgement calls it cannot make. Source: [Impeccable](https://github.com/pbakaus/impeccable), Apache 2.0.
<!-- SELVEDGE:END -->
