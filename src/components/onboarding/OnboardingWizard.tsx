import { useMemo, useState } from 'react';
import {
  Check,
  ArrowRight,
  ArrowLeft,
  Sparkles,
  Upload,
  Home,
  Link as LinkIcon,
  Eye,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import type { TablesInsert } from '@/integrations/supabase/types';
import { recordFirstLinkCopied } from '@/lib/activation';
import { STREET_SIGN_THEME_ID } from '@/lib/profileLook';
import {
  detectBrowserTimeZone,
  isValidTimeZone,
  listTimeZones,
  timeZoneLabel,
} from '@/lib/timeZone';
import { SETUP_TIPS_WORDING } from '../../../supabase/functions/_shared/setup-tips-consent';

/**
 * OnboardingWizard Component
 * 5-step guided onboarding to get agents from signup to shareable profile in <10 minutes
 */

/** One of the starter themes offered on step 1. */
interface OnboardingTemplate {
  id: string;
  name: string;
  description: string;
  colors: string[];
}

/** Step 2's fields. */
// Every id here must be a real DEFAULT_THEMES id, because it is stored
// verbatim in profiles.theme and looked up by getCurrentTheme.
//
// 'luxury' and 'coastal' were not themes — the ids are 'luxe' and 'ocean' —
// so two of the four choices in a MANDATORY step resolved to nothing. The
// public page skipped preset names entirely on top of that, so the step
// changed nothing whichever card the agent picked (US-108). The friendly
// labels are kept; only the ids are corrected.
export const ONBOARDING_TEMPLATES = [
  {
    id: STREET_SIGN_THEME_ID,
    name: 'Street Sign',
    description: 'Bold & easy to read',
    colors: ['#0b5a3c', '#ffffff'],
  },
  {
    id: 'luxe',
    name: 'Luxury',
    description: 'High-end properties',
    colors: ['#1e3a8a', '#d4af37'],
  },
  {
    id: 'modern',
    name: 'Modern Clean',
    description: 'Minimalist & professional',
    colors: ['#2563eb', '#10b981'],
  },
  {
    id: 'ocean',
    name: 'Coastal',
    description: 'Beach & waterfront',
    colors: ['#0891b2', '#06b6d4'],
  },
  {
    id: 'classic',
    name: 'Classic',
    description: 'Traditional & timeless',
    colors: ['#7c3aed', '#a855f7'],
  },
];

/** The first day an account starts with Street Sign. */
const STREET_SIGN_SINCE = Date.parse('2026-12-23T00:00:00Z');

/**
 * The card already chosen when the wizard opens: Street Sign for a new account
 * and nothing for one that was here before, so an agent who comes back to an
 * unfinished setup keeps the page they had (US-161). By date as well as by the
 * stored theme, for a database that does not have the new default yet.
 */
export function initialTemplate(
  profile?: { theme?: string | null; created_at?: string | null } | null
): string | null {
  if (profile?.theme === STREET_SIGN_THEME_ID) return STREET_SIGN_THEME_ID;
  if (profile?.theme && profile.theme !== 'default') return null;
  const created = Date.parse(profile?.created_at ?? '');
  return created >= STREET_SIGN_SINCE ? STREET_SIGN_THEME_ID : null;
}

interface ProfileBasics {
  photo: File | null;
  photoPreview: string | null;
  fullName: string;
  title: string;
  bio: string;
  phone: string;
  location: string;
  /**
   * US-446: an IANA zone, prefilled from the stored one or this device's, or
   * '' when neither is known. The morning email and "due today" follow it.
   */
  timeZone: string;
}

/**
 * Step 3's fields. `price`, `beds` and `baths` are the raw input strings.
 *
 * US-238: address, city, state and zip are separate fields. This was one
 * free-text "123 Main St, Austin, TX 78701" box split on commas by the page,
 * so "123 Main St Austin TX" became a listing with an empty city.
 */
export interface FirstListing {
  photo: File | null;
  photoPreview: string | null;
  address: string;
  city: string;
  state: string;
  zip: string;
  price: string;
  beds: string;
  baths: string;
  status: 'active' | 'sold';
}

/** Everything the wizard collects, handed to onComplete for persisting. */
export interface OnboardingWizardData {
  templateChoice: string | null;
  profileBasics: ProfileBasics;
  firstListing: FirstListing;
  importOption: 'scratch' | 'linktree' | null;
  /** US-745: ticked the box for setup emails. Never ticked for them. */
  setupTips: boolean;
}

/**
 * Whether step 3 is untouched (skip it), filled enough to become a listing, or
 * started and not finished. A listing needs a street address, a city and a
 * price with a number in it — `listings.city` and `price` are NOT NULL, and an
 * empty city or a '0' price is a broken card on the agent's public page.
 */
export type FirstListingState = 'empty' | 'complete' | 'incomplete';

export function firstListingState(listing: FirstListing): FirstListingState {
  const started =
    listing.photo !== null ||
    [
      listing.address,
      listing.city,
      listing.state,
      listing.zip,
      listing.price,
      listing.beds,
      listing.baths,
    ].some((v) => v.trim() !== '');
  if (!started) return 'empty';
  const hasPrice = /[1-9]/.test(listing.price);
  return listing.address.trim() && listing.city.trim() && hasPrice ? 'complete' : 'incomplete';
}

/**
 * The listings row for step 3, or null when there is nothing complete to save.
 * Never invents a city or a price.
 */
export function buildFirstListingInsert(
  userId: string,
  listing: FirstListing,
  photoUrl: string | null
): TablesInsert<'listings'> | null {
  if (firstListingState(listing) !== 'complete') return null;
  // Typed, not `any` (US-106): beds/baths are GENERATED so they are omitted;
  // bathrooms is numeric so 2.5 stays 2.5; the column is is_featured.
  return {
    user_id: userId,
    address: listing.address.trim(),
    city: listing.city.trim(),
    state: listing.state.trim() || null,
    zip_code: listing.zip.trim() || null,
    price: listing.price.trim(),
    // bedrooms/bathrooms are NOT NULL with a 0 default; an empty field means
    // "not stated", which is 0 rather than a failed insert.
    bedrooms: Number(listing.beds) || 0,
    bathrooms: Number(listing.baths) || 0,
    status: listing.status || 'active',
    is_featured: true,
    photos: photoUrl ? [photoUrl] : [],
  };
}

interface OnboardingWizardProps {
  /**
   * Persists the collected data. Resolves true when it saved; false leaves the
   * agent where they are with everything they typed (US-238).
   */
  onComplete: (wizardData: OnboardingWizardData) => Promise<boolean>;
  /** Leaves the wizard once the profile is saved. */
  onFinish: () => void;
  /** True while onComplete is in flight; the page draws the overlay. */
  isSaving?: boolean;
  /** Show the setup-emails box: this agent's signup had no form to ask on (US-745). */
  askSetupTips?: boolean;
  /** Why the last save failed, shown inline next to the button that retries it. */
  saveError?: string | null;
  userProfile?: {
    full_name?: string | null;
    username?: string | null;
    timezone?: string | null;
    theme?: string | null;
    created_at?: string | null;
  } | null;
}

export function OnboardingWizard({
  onComplete,
  onFinish,
  isSaving = false,
  saveError = null,
  askSetupTips = false,
  userProfile,
}: OnboardingWizardProps) {
  const [currentStep, setCurrentStep] = useState(1);
  // US-238: set only once onComplete resolves true. Step 5 used to announce
  // "Your Profile is Live!" and offer Copy Link before anything was saved.
  const [saved, setSaved] = useState(false);
  const [wizardData, setWizardData] = useState<OnboardingWizardData>({
    templateChoice: initialTemplate(userProfile),
    profileBasics: {
      photo: null as File | null,
      photoPreview: null as string | null,
      fullName: userProfile?.full_name || '',
      title: '',
      bio: '',
      phone: '',
      location: '',
      timeZone: initialOnboardingTimeZone(userProfile?.timezone),
    },
    firstListing: {
      photo: null as File | null,
      photoPreview: null as string | null,
      address: '',
      city: '',
      state: '',
      zip: '',
      price: '',
      beds: '',
      baths: '',
      status: 'active' as 'active' | 'sold',
    },
    importOption: null as 'scratch' | 'linktree' | null,
    setupTips: false,
  });

  const totalSteps = 5;
  const progress = (currentStep / totalSteps) * 100;

  const steps = [
    { number: 1, title: 'Choose Template', icon: Sparkles },
    { number: 2, title: 'Profile Basics', icon: Upload },
    { number: 3, title: 'First Listing', icon: Home },
    { number: 4, title: 'Preview', icon: Eye },
    { number: 5, title: 'Share', icon: LinkIcon },
  ];

  const templates = ONBOARDING_TEMPLATES;

  // Step 4 is where the profile is saved: step 5 can then truthfully say it is
  // live. A failed save leaves currentStep and wizardData untouched.
  const saveStep = totalSteps - 1;

  const handleNext = async () => {
    if (currentStep === saveStep) {
      if (await onComplete(wizardData)) {
        setSaved(true);
        setCurrentStep(totalSteps);
      }
    } else if (currentStep < totalSteps) {
      setCurrentStep(currentStep + 1);
    } else {
      onFinish();
    }
  };

  const handleBack = () => {
    if (currentStep > 1) {
      setCurrentStep(currentStep - 1);
    }
  };

  const handleSkipToEnd = async () => {
    if (await onComplete(wizardData)) {
      onFinish();
    }
  };

  const listingState = firstListingState(wizardData.firstListing);

  const canProceed = () => {
    switch (currentStep) {
      case 1:
        return wizardData.templateChoice !== null;
      case 2:
        return wizardData.profileBasics.fullName && wizardData.profileBasics.title;
      case 3:
        // Optional, but a half-filled listing cannot be saved.
        return listingState !== 'incomplete';
      case 4:
        return true;
      case 5:
        return true;
      default:
        return false;
    }
  };

  return (
    <div className="min-h-screen bg-muted/40 py-8 px-4">
      <div className="max-w-4xl mx-auto">
        {/* Header with Progress */}
        <div className="mb-8">
          <div className="flex items-center justify-between mb-4">
            <h1 className="text-2xl font-bold text-gray-900">Setup Your AgentBio Profile</h1>
            {!saved && (
              <Button variant="ghost" size="sm" onClick={handleSkipToEnd} disabled={isSaving}>
                Skip Setup
              </Button>
            )}
          </div>
          <Progress value={progress} className="h-2 mb-4" />
          <div className="flex items-center justify-between">
            {steps.map((step) => (
              <div
                key={step.number}
                className={`flex items-center gap-2 ${
                  step.number === currentStep
                    ? 'text-brand-600 font-semibold'
                    : step.number < currentStep
                      ? 'text-green-700'
                      : 'text-gray-600'
                }`}
              >
                {step.number < currentStep ? (
                  <div className="w-8 h-8 rounded-full bg-green-500 flex items-center justify-center">
                    <Check className="h-5 w-5 text-white" />
                  </div>
                ) : (
                  <div
                    className={`w-8 h-8 rounded-full flex items-center justify-center ${
                      step.number === currentStep
                        ? 'bg-brand-600 text-white'
                        : 'bg-gray-200 text-gray-700'
                    }`}
                  >
                    {step.number}
                  </div>
                )}
                <span className="hidden md:inline text-sm">{step.title}</span>
              </div>
            ))}
          </div>
        </div>

        {/* Step Content */}
        <Card className="p-8 bg-white shadow-xl">
          {currentStep === 1 && (
            <StepChooseTemplate
              templates={templates}
              selected={wizardData.templateChoice}
              onSelect={(id) => setWizardData({ ...wizardData, templateChoice: id })}
            />
          )}

          {currentStep === 2 && (
            <>
              <StepProfileBasics
                data={wizardData.profileBasics}
                onChange={(data) => setWizardData({ ...wizardData, profileBasics: data })}
              />
              {askSetupTips && (
                <label className="mt-6 flex min-h-[44px] cursor-pointer items-start gap-3 text-sm text-gray-700">
                  <input
                    type="checkbox"
                    checked={wizardData.setupTips}
                    onChange={(e) => setWizardData({ ...wizardData, setupTips: e.target.checked })}
                    className="mt-1 flex-shrink-0 rounded border-gray-300"
                  />
                  <span>{SETUP_TIPS_WORDING} (Optional)</span>
                </label>
              )}
            </>
          )}

          {currentStep === 3 && (
            <StepFirstListing
              data={wizardData.firstListing}
              onChange={(data) => setWizardData({ ...wizardData, firstListing: data })}
            />
          )}

          {currentStep === 4 && <StepPreview wizardData={wizardData} />}

          {currentStep === 5 && (
            <StepShare username={userProfile?.username || 'yourname'} saved={saved} />
          )}
        </Card>

        {/* US-238: inline, directly above the button that retries, so it is on
            screen on a phone where a toast in the corner was not. */}
        {saveError && (
          <div
            id="onboarding-save-error"
            role="alert"
            className="mt-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
          >
            <p className="font-semibold">Your profile was not saved.</p>
            <p className="mt-1">{saveError}</p>
          </div>
        )}

        {currentStep === 3 && listingState === 'incomplete' && (
          <p className="mt-6 text-sm text-gray-700">
            To add this listing, fill in the street address, city and price — or clear the fields to
            skip it for now.
          </p>
        )}

        {/* Navigation */}
        <div className="flex items-center justify-between gap-3 mt-8">
          <Button
            variant="outline"
            onClick={handleBack}
            // Back from step 5 would lead to a second save and a second listing.
            disabled={currentStep === 1 || saved || isSaving}
          >
            <ArrowLeft className="h-4 w-4 mr-2" />
            Back
          </Button>
          <div className="hidden sm:block text-sm text-gray-600">
            Step {currentStep} of {totalSteps} • ~{10 - currentStep * 2} min remaining
          </div>
          <Button
            onClick={handleNext}
            disabled={!canProceed() || isSaving}
            aria-describedby={saveError ? 'onboarding-save-error' : undefined}
          >
            {currentStep === totalSteps
              ? 'Go to Dashboard'
              : currentStep === saveStep
                ? saveError
                  ? 'Try again'
                  : 'Save & publish'
                : 'Next'}
            <ArrowRight className="h-4 w-4 ml-2" />
          </Button>
        </div>
      </div>
    </div>
  );
}

// Step Components
function StepChooseTemplate({
  templates,
  selected,
  onSelect,
}: {
  templates: OnboardingTemplate[];
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <div>
      <h2 className="text-2xl font-bold mb-2">Choose Your Style</h2>
      <p className="text-gray-600 mb-6">
        Select a template to match your brand. You can customize it later.
      </p>
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        {templates.map((template) => (
          <button
            key={template.id}
            type="button"
            aria-pressed={selected === template.id}
            onClick={() => onSelect(template.id)}
            className={`p-4 rounded-xl border-2 transition-all ${
              selected === template.id
                ? 'border-brand-600 bg-brand-50'
                : 'border-gray-200 hover:border-gray-300'
            }`}
          >
            <div
              className="mb-3 flex h-24 w-full flex-col overflow-hidden rounded-lg border border-gray-200"
              aria-hidden="true"
            >
              <span className="flex-1" style={{ background: template.colors[0] }} />
              <span className="h-8" style={{ background: template.colors[1] }} />
            </div>
            <div className="font-semibold text-sm">{template.name}</div>
            <div className="text-xs text-gray-500">{template.description}</div>
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * US-446: the zone the wizard starts on — the one already saved, else this
 * device's, else '' (nothing chosen, so nothing is written).
 */
export function initialOnboardingTimeZone(
  stored: string | null | undefined,
  detected: string | null = detectBrowserTimeZone()
): string {
  if (isValidTimeZone(stored)) return stored;
  return detected ?? '';
}

function StepProfileBasics({
  data,
  onChange,
}: {
  data: ProfileBasics;
  onChange: (data: ProfileBasics) => void;
}) {
  const zones = useMemo(() => listTimeZones([data.timeZone]), [data.timeZone]);
  const zoneLabels = useMemo(() => {
    const now = new Date();
    return new Map(zones.map((zone) => [zone, timeZoneLabel(zone, now)]));
  }, [zones]);

  const handlePhotoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onloadend = () => {
        onChange({ ...data, photo: file, photoPreview: reader.result as string });
      };
      reader.readAsDataURL(file);
    }
  };

  return (
    <div>
      <h2 className="text-2xl font-bold mb-2">Your Profile Basics</h2>
      <p className="text-gray-600 mb-6">Add your photo and basic info. Takes ~2 minutes.</p>
      <div className="space-y-4">
        {/* Photo Upload */}
        <div>
          <label className="block text-sm font-medium mb-2">Profile Photo</label>
          <div className="flex items-center gap-4">
            <div className="w-24 h-24 rounded-full bg-gray-200 overflow-hidden">
              {data.photoPreview ? (
                <img src={data.photoPreview} alt="Preview" className="w-full h-full object-cover" />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-gray-400">
                  <Upload className="h-8 w-8" />
                </div>
              )}
            </div>
            <div>
              <input
                type="file"
                id="photo-upload"
                accept="image/*"
                onChange={handlePhotoUpload}
                className="hidden"
              />
              <Button asChild variant="outline" size="sm">
                <label htmlFor="photo-upload" className="cursor-pointer">
                  Upload Photo
                </label>
              </Button>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="onboarding-full-name" className="block text-sm font-medium mb-2">
              Full Name *
            </label>
            <input
              id="onboarding-full-name"
              type="text"
              value={data.fullName}
              onChange={(e) => onChange({ ...data, fullName: e.target.value })}
              placeholder="Sarah Johnson"
              className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-brand-500"
              required
            />
          </div>
          <div>
            <label htmlFor="onboarding-title" className="block text-sm font-medium mb-2">
              Title *
            </label>
            <input
              id="onboarding-title"
              type="text"
              value={data.title}
              onChange={(e) => onChange({ ...data, title: e.target.value })}
              placeholder="Luxury Home Specialist"
              className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-brand-500"
              required
            />
          </div>
        </div>

        <div>
          <label htmlFor="onboarding-bio" className="block text-sm font-medium mb-2">
            Bio (optional)
          </label>
          <textarea
            id="onboarding-bio"
            value={data.bio}
            onChange={(e) => onChange({ ...data, bio: e.target.value })}
            placeholder="Helping families find their dream homes..."
            className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-brand-500 h-24 resize-none"
          />
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="onboarding-phone" className="block text-sm font-medium mb-2">
              Phone (optional)
            </label>
            <input
              id="onboarding-phone"
              type="tel"
              value={data.phone}
              onChange={(e) => onChange({ ...data, phone: e.target.value })}
              placeholder="(555) 123-4567"
              className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-brand-500"
            />
          </div>
          <div>
            <label htmlFor="onboarding-location" className="block text-sm font-medium mb-2">
              Location (optional)
            </label>
            <input
              id="onboarding-location"
              type="text"
              value={data.location}
              onChange={(e) => onChange({ ...data, location: e.target.value })}
              placeholder="Austin, TX"
              className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-brand-500"
            />
          </div>
        </div>

        <div>
          <label htmlFor="onboarding-timezone" className="block text-sm font-medium mb-2">
            Time zone
          </label>
          <select
            id="onboarding-timezone"
            value={data.timeZone}
            onChange={(e) => onChange({ ...data, timeZone: e.target.value })}
            aria-describedby="onboarding-timezone-hint"
            className="w-full min-h-[44px] px-4 py-2 border rounded-lg bg-white focus:ring-2 focus:ring-brand-500"
          >
            {data.timeZone === '' && <option value="">Choose your time zone</option>}
            {zones.map((zone) => (
              <option key={zone} value={zone}>
                {zoneLabels.get(zone)}
              </option>
            ))}
          </select>
          <p id="onboarding-timezone-hint" className="mt-1 text-xs text-gray-500">
            Your morning email arrives in your own morning, and follow-ups fall due by your own day.
            You can change it later in Settings.
          </p>
        </div>
      </div>
    </div>
  );
}

function StepFirstListing({
  data,
  onChange,
}: {
  data: FirstListing;
  onChange: (data: FirstListing) => void;
}) {
  const handlePhotoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onloadend = () => {
        onChange({ ...data, photo: file, photoPreview: reader.result as string });
      };
      reader.readAsDataURL(file);
    }
  };

  return (
    <div>
      <h2 className="text-2xl font-bold mb-2">Add Your First Listing</h2>
      <p className="text-gray-600 mb-6">
        Showcase a property to make your profile pop. You can skip and add later.
      </p>
      <div className="space-y-4">
        {/* Photo Upload */}
        <div>
          <label className="block text-sm font-medium mb-2">Property Photo</label>
          <div className="flex items-center gap-4">
            <div className="w-32 h-24 rounded-lg bg-gray-200 overflow-hidden">
              {data.photoPreview ? (
                <img
                  src={data.photoPreview}
                  alt="Property"
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-gray-400">
                  <Home className="h-8 w-8" />
                </div>
              )}
            </div>
            <div>
              <input
                type="file"
                id="listing-photo"
                accept="image/*"
                onChange={handlePhotoUpload}
                className="hidden"
              />
              <Button asChild variant="outline" size="sm">
                <label htmlFor="listing-photo" className="cursor-pointer">
                  Upload Photo
                </label>
              </Button>
            </div>
          </div>
        </div>

        <div>
          <label htmlFor="listing-address" className="block text-sm font-medium mb-2">
            Street address
          </label>
          <input
            id="listing-address"
            type="text"
            autoComplete="street-address"
            value={data.address}
            onChange={(e) => onChange({ ...data, address: e.target.value })}
            placeholder="123 Main St"
            className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-brand-500"
          />
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <div className="col-span-2">
            <label htmlFor="listing-city" className="block text-sm font-medium mb-2">
              City
            </label>
            <input
              id="listing-city"
              type="text"
              autoComplete="address-level2"
              value={data.city}
              onChange={(e) => onChange({ ...data, city: e.target.value })}
              placeholder="Austin"
              className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-brand-500"
            />
          </div>
          <div>
            <label htmlFor="listing-state" className="block text-sm font-medium mb-2">
              State
            </label>
            <input
              id="listing-state"
              type="text"
              autoComplete="address-level1"
              value={data.state}
              onChange={(e) => onChange({ ...data, state: e.target.value })}
              placeholder="TX"
              className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-brand-500"
            />
          </div>
          <div>
            <label htmlFor="listing-zip" className="block text-sm font-medium mb-2">
              ZIP
            </label>
            <input
              id="listing-zip"
              type="text"
              inputMode="numeric"
              autoComplete="postal-code"
              value={data.zip}
              onChange={(e) => onChange({ ...data, zip: e.target.value })}
              placeholder="78701"
              className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-brand-500"
            />
          </div>
        </div>

        <div className="grid grid-cols-3 gap-4">
          <div>
            <label htmlFor="listing-price" className="block text-sm font-medium mb-2">
              Price
            </label>
            <input
              id="listing-price"
              type="text"
              inputMode="decimal"
              value={data.price}
              onChange={(e) => onChange({ ...data, price: e.target.value })}
              placeholder="$750,000"
              className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-brand-500"
            />
          </div>
          <div>
            <label htmlFor="listing-beds" className="block text-sm font-medium mb-2">
              Beds
            </label>
            <input
              id="listing-beds"
              type="number"
              value={data.beds}
              onChange={(e) => onChange({ ...data, beds: e.target.value })}
              placeholder="3"
              className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-brand-500"
            />
          </div>
          <div>
            <label htmlFor="listing-baths" className="block text-sm font-medium mb-2">
              Baths
            </label>
            <input
              id="listing-baths"
              type="number"
              value={data.baths}
              onChange={(e) => onChange({ ...data, baths: e.target.value })}
              placeholder="2"
              className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-brand-500"
            />
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium mb-2">Status</label>
          <div className="flex gap-4">
            <label className="flex items-center gap-2">
              <input
                type="radio"
                checked={data.status === 'active'}
                onChange={() => onChange({ ...data, status: 'active' })}
                className="text-brand-600"
              />
              <span>Active Listing</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                checked={data.status === 'sold'}
                onChange={() => onChange({ ...data, status: 'sold' })}
                className="text-brand-600"
              />
              <span>Sold Property</span>
            </label>
          </div>
        </div>
      </div>
    </div>
  );
}

function StepPreview({ wizardData }: { wizardData: OnboardingWizardData }) {
  return (
    <div>
      <h2 className="text-2xl font-bold mb-2">Preview Your Profile</h2>
      <p className="text-gray-600 mb-6">
        Here&apos;s how your profile will look. You can edit everything later.
      </p>
      <div className="bg-gray-50 rounded-xl p-8 border border-gray-200">
        {/* Mock Profile Preview */}
        <div className="bg-white rounded-xl shadow-lg p-6 max-w-md mx-auto">
          <div className="flex flex-col items-center mb-6">
            {wizardData.profileBasics.photoPreview ? (
              <img
                src={wizardData.profileBasics.photoPreview}
                alt="Profile"
                className="w-24 h-24 rounded-full object-cover mb-4"
              />
            ) : (
              <div className="w-24 h-24 rounded-full bg-gray-300 mb-4" />
            )}
            <h3 className="text-xl font-bold">
              {wizardData.profileBasics.fullName || 'Your Name'}
            </h3>
            <p className="text-sm text-gray-600">
              {wizardData.profileBasics.title || 'Your Title'}
            </p>
            {wizardData.profileBasics.location && (
              <p className="text-sm text-gray-500">{wizardData.profileBasics.location}</p>
            )}
          </div>

          {wizardData.profileBasics.bio && (
            <p className="text-sm text-gray-700 text-center mb-4">{wizardData.profileBasics.bio}</p>
          )}

          {wizardData.firstListing.photoPreview && (
            <div className="border border-gray-200 rounded-lg overflow-hidden">
              <img
                src={wizardData.firstListing.photoPreview}
                alt="Listing"
                className="w-full h-48 object-cover"
              />
              <div className="p-4">
                <div className="font-semibold text-lg text-brand-600 mb-1">
                  {wizardData.firstListing.price || '$XXX,XXX'}
                </div>
                <div className="text-sm text-gray-700 mb-2">
                  {[wizardData.firstListing.address, wizardData.firstListing.city]
                    .map((part) => part.trim())
                    .filter(Boolean)
                    .join(', ') || 'Property Address'}
                </div>
                {(wizardData.firstListing.beds || wizardData.firstListing.baths) && (
                  <div className="text-sm text-gray-600">
                    {wizardData.firstListing.beds} bd • {wizardData.firstListing.baths} ba
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function StepShare({ username, saved }: { username: string; saved: boolean }) {
  const profileUrl = `agentbio.net/${username}`;
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    if (!saved) return;
    void navigator.clipboard
      .writeText(`https://${profileUrl}`)
      .then(recordFirstLinkCopied)
      .catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="text-center">
      <div className="w-16 h-16 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-4">
        <Check className="h-8 w-8 text-green-600" />
      </div>
      <h2 className="text-2xl font-bold mb-2">
        {saved ? '🎉 Your Profile is Live!' : 'Almost there'}
      </h2>
      <p className="text-gray-600 mb-8">
        {saved
          ? 'Share your link on Instagram, Facebook, business cards, and everywhere you connect with clients.'
          : 'Your link will work as soon as your profile is saved.'}
      </p>

      <div className="bg-muted rounded-xl p-6 mb-6">
        <div className="text-sm text-gray-600 mb-2">Your AgentBio Link</div>
        <div className="text-2xl font-bold text-brand-600 mb-4 break-all">{profileUrl}</div>
        <Button onClick={handleCopy} size="lg" className="mb-4" disabled={!saved}>
          {copied ? 'Copied!' : 'Copy Link'}
        </Button>
      </div>

      <div className="space-y-3 text-left max-w-md mx-auto">
        <h3 className="font-semibold text-center mb-4">Next Steps:</h3>
        <div className="flex items-start gap-3">
          <div className="w-6 h-6 rounded-full bg-brand-100 flex items-center justify-center flex-shrink-0">
            1
          </div>
          <div>
            <div className="font-medium">Add it to Instagram bio</div>
            <div className="text-sm text-gray-600">
              Replace your current link with your AgentBio URL
            </div>
          </div>
        </div>
        <div className="flex items-start gap-3">
          <div className="w-6 h-6 rounded-full bg-brand-100 flex items-center justify-center flex-shrink-0">
            2
          </div>
          <div>
            <div className="font-medium">Add more listings</div>
            <div className="text-sm text-gray-600">
              Showcase your sold properties and active listings
            </div>
          </div>
        </div>
        <div className="flex items-start gap-3">
          <div className="w-6 h-6 rounded-full bg-brand-100 flex items-center justify-center flex-shrink-0">
            3
          </div>
          <div>
            <div className="font-medium">Customize your theme</div>
            <div className="text-sm text-gray-600">
              Match your personal brand with colors and fonts
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
