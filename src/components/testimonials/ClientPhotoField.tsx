import { useEffect, useMemo, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { checkTestimonialPhoto, TESTIMONIAL_PHOTO_ACCEPT } from '@/lib/testimonialPhoto';

interface ClientPhotoFieldProps {
  /** A file just picked, the address of a stored photo, or null for none. */
  value: File | string | null;
  onChange: (value: File | null) => void;
}

/** Pick, preview and remove the client's photo on a testimonial (US-721). */
export function ClientPhotoField({ value, onChange }: ClientPhotoFieldProps) {
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const preview = useMemo(
    () => (value instanceof File ? URL.createObjectURL(value) : value),
    [value]
  );
  useEffect(() => {
    if (value instanceof File && preview) return () => URL.revokeObjectURL(preview);
  }, [value, preview]);

  const pick = async (file: File | undefined) => {
    // The same file can be chosen again after it was removed or refused.
    if (input.current) input.current.value = '';
    if (!file) return;
    const refused = await checkTestimonialPhoto(file);
    setProblem(refused);
    if (!refused) onChange(file);
  };

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">Client photo (optional)</p>
      <div className="flex items-center gap-4">
        {preview && (
          <img src={preview} alt="Client" className="h-16 w-16 rounded-full object-cover" />
        )}
        <Button type="button" variant="outline" onClick={() => input.current?.click()}>
          <Upload className="mr-2 h-4 w-4" aria-hidden="true" />
          {preview ? 'Change photo' : 'Add photo'}
        </Button>
        {preview && (
          <Button type="button" variant="ghost" onClick={() => onChange(null)}>
            Remove
          </Button>
        )}
      </div>
      <input
        ref={input}
        type="file"
        accept={TESTIMONIAL_PHOTO_ACCEPT}
        className="hidden"
        aria-label="Client photo"
        onChange={(e) => void pick(e.target.files?.[0])}
      />
      {problem ? (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          JPG, PNG or WebP, up to 5MB. Shown on your page beside the review.
        </p>
      )}
    </div>
  );
}
