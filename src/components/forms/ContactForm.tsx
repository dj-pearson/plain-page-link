import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { FormField, TextareaField } from './FormField';
import { FormPrivacyNotice } from './FormPrivacyNotice';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Mail, Loader2, CheckCircle, AlertCircle } from 'lucide-react';
import { submitLead, trackFormSubmission } from '@/lib/leadSubmission';
import { useSpamGuard } from '@/hooks/useSpamGuard';
import { useFormOpenTracking } from '@/hooks/useFormOpenTracking';
import { EmailConsentField } from './EmailConsentField';
import { formConsent } from '../../../supabase/functions/_shared/email-consent';
import { HoneypotField } from './HoneypotField';
import { logger } from '@/lib/logger';

// US-228: an email OR a phone, and no minimum message length. "Message must
// be at least 10 characters" stood between a visitor typing "Call me" and a
// lead, and a phone number alone could not be sent at all.
const contactSchema = z
  .object({
    name: z.string().min(2, 'Name must be at least 2 characters'),
    email: z.union([z.literal(''), z.string().email('Please enter a valid email address')]),
    phone: z.union([z.literal(''), z.string().min(7, 'Please enter a valid phone number')]),
    message: z.string().max(2000).optional(),
  })
  .refine((d) => d.email !== '' || d.phone !== '', {
    message: 'Please give an email or a phone number',
    path: ['email'],
  });

type ContactFormData = z.infer<typeof contactSchema>;

interface ContactFormProps {
  agentId: string;
  agentName: string;
  /**
   * The property the visitor is asking about, when the form was opened from
   * one. Its id reaches leads.listing_id and its address leads.property_address,
   * so the lead arrives in the CRM attached to the listing rather than as an
   * anonymous enquiry (US-096).
   */
  listing?: { id: string; address: string };
  onSuccess?: () => void;
}

export function ContactForm({ agentId, agentName, listing, onSuccess }: ContactFormProps) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);
  // Whether the visitor gave an email, kept past reset() so the success copy
  // can say how they will hear back (US-246).
  const [gaveEmail, setGaveEmail] = useState(false);
  const [mayEmail, setMayEmail] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { honeypotRef, signals } = useSpamGuard();
  useFormOpenTracking(agentId, 'contact_form');
  const {
    register,
    handleSubmit,
    formState: { errors },
    reset,
  } = useForm<ContactFormData>({
    resolver: zodResolver(contactSchema),
  });

  const onSubmit = async (data: ContactFormData) => {
    setIsSubmitting(true);
    setError(null);
    try {
      // Goes through submitLead like the other three public forms. The direct
      // EdgeFunctions.submitLead call this replaced sent no user_id and no
      // lead_type, both of which submit-lead's validateLeadData() requires, so
      // every "Send Message" was a 400 the visitor saw as a generic failure
      // (US-095).
      const result = await submitLead({
        spam: signals(),
        agentId,
        leadType: 'contact',
        name: data.name,
        email: data.email || undefined,
        phone: data.phone || undefined,
        listingId: listing?.id,
        emailConsent: formConsent('contact_form', agentName, mayEmail),
        data: {
          message: data.message,
          ...(listing ? { address: listing.address } : {}),
        },
        source: listing ? 'listing_inquiry' : 'contact_form',
      });

      if (!result.success) {
        throw new Error(result.error || 'Failed to send message');
      }

      trackFormSubmission(agentId, 'contact_form', true);
      setGaveEmail(!!data.email);
      setIsSuccess(true);
      reset();
      setMayEmail(false);

      setTimeout(() => {
        setIsSuccess(false);
        onSuccess?.();
      }, 3000);
    } catch (err) {
      logger.error('Error submitting contact form', err as Error);
      trackFormSubmission(agentId, 'contact_form', false);
      setError(err instanceof Error ? err.message : 'Failed to send message. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isSuccess) {
    return (
      <Card className="border-green-200 bg-green-50">
        <CardContent className="pt-6">
          <div className="flex flex-col items-center text-center space-y-4">
            <CheckCircle className="w-16 h-16 text-green-600" />
            <div>
              <h3 className="text-lg font-semibold text-green-900">Message Sent!</h3>
              <p className="text-sm text-green-700 mt-1">
                {agentName} will get back to you shortly.
              </p>
              {/* US-246: a phone-only visitor (US-228) was told to check an
                  inbox they never gave. submit-lead sends its auto-reply only
                  when there is an address and the daily cap allows, so this
                  promises no confirmation either way. */}
              <p className="text-xs text-green-600 mt-2">
                {gaveEmail
                  ? 'Look out for a reply at the email address you gave.'
                  : `${agentName} will reach you at the phone number you gave.`}
              </p>
            </div>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Mail className="w-5 h-5" />
          Send a Message
        </CardTitle>
        <CardDescription>
          {listing
            ? `Ask ${agentName} about ${listing.address}`
            : `Get in touch with ${agentName} directly`}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {error && (
          <div
            role="alert"
            className="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2"
          >
            <AlertCircle className="w-5 h-5 text-red-600 flex-shrink-0 mt-0.5" />
            <p className="text-sm text-red-800">{error}</p>
          </div>
        )}
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <HoneypotField ref={honeypotRef} />
          <FormField
            label="Your Name"
            id="name"
            placeholder="John Doe"
            error={errors.name?.message}
            required
            {...register('name')}
          />

          <FormField
            label="Email Address"
            id="email"
            type="email"
            placeholder="john@example.com"
            error={errors.email?.message}
            {...register('email')}
          />

          <FormField
            label="Phone Number"
            id="phone"
            type="tel"
            placeholder="(555) 123-4567"
            error={errors.phone?.message}
            {...register('phone')}
          />

          <TextareaField
            label="Message"
            id="message"
            placeholder={
              listing
                ? `I'd like to see ${listing.address}. When are you available?`
                : 'Tell me about your real estate needs...'
            }
            rows={4}
            error={errors.message?.message}
            {...register('message')}
          />

          <EmailConsentField
            id="contact-email-consent"
            agentName={agentName}
            checked={mayEmail}
            onChange={setMayEmail}
          />

          <Button type="submit" className="w-full" disabled={isSubmitting}>
            {isSubmitting ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Sending...
              </>
            ) : (
              <>
                <Mail className="mr-2 h-4 w-4" />
                Send Message
              </>
            )}
          </Button>

          <FormPrivacyNotice assurance="Your information is secure and will never be sold." />
        </form>
      </CardContent>
    </Card>
  );
}
