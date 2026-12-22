/**
 * The top of an agent's page, drawn for the opening section and labelled as a
 * sample. "Casey Sample" is nobody: no photo, no sales figure, no price, so
 * nothing here can be read as an agent's results.
 */
import { Mail, MapPin, MessageSquare, Phone, ShieldCheck } from 'lucide-react';

const ROW =
  'flex h-11 items-center justify-center gap-2 rounded-md text-sm font-semibold text-white';

export function SamplePage() {
  return (
    <figure className="mx-auto w-full max-w-[320px]">
      <figcaption className="mb-3 text-center text-sm font-semibold">
        A sample agent page. Yours has your name on it.
      </figcaption>
      <div
        aria-hidden="true"
        className="h-[330px] overflow-hidden rounded-t-[34px] border-[10px] border-b-0 border-brand-900 bg-gray-50 px-5 pt-8 text-center text-gray-900 sm:h-[430px]"
      >
        <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-brand-600 text-2xl font-bold text-white">
          CS
        </div>
        <p className="mt-4 text-xl font-black">Casey Sample</p>
        <p className="text-sm font-semibold text-brand-600">Sample Agent, Example Realty</p>
        <p className="mt-3 text-sm leading-relaxed text-gray-700">
          I help first-time buyers and growing families find a home in Exampleton.
        </p>
        <p className="mt-3 flex items-center justify-center gap-1.5 text-xs text-gray-600">
          <MapPin className="h-3.5 w-3.5 text-brand-600" />
          Exampleton and Sampleville
        </p>
        <p className="mt-1.5 flex items-center justify-center gap-1.5 text-xs text-gray-600">
          <ShieldCheck className="h-3.5 w-3.5 text-brand-600" />
          License #SAMPLE-000
        </p>
        <div className="mt-5 space-y-2 rounded-t-lg bg-white p-3">
          <div className={`${ROW} bg-brand-600`}>
            <Phone className="h-4 w-4" />
            Call
          </div>
          <div className={`${ROW} bg-gray-700`}>
            <Mail className="h-4 w-4" />
            Email
          </div>
          <div className={`${ROW} bg-gray-700`}>
            <MessageSquare className="h-4 w-4" />
            Text
          </div>
        </div>
      </div>
    </figure>
  );
}
