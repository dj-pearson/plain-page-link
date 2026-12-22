/**
 * The two things an agent prints for an open house (US-720): a flyer to hand
 * out and a sign to put up. Each is one US Letter page, 816 x 1056 CSS pixels.
 *
 * Real estate advertising, so both carry the agent's name, brokerage and
 * license number and the Equal Housing Opportunity mark, as the public page
 * does. The sign is type, vector shapes and HUD's print-size logo, so a sign shop
 * can enlarge it.
 */
import type { ReactNode } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { EqualHousingMark } from '@/components/profile/EqualHousingMark';

export const SHEET_WIDTH_PX = 816;
export const SHEET_HEIGHT_PX = 1056;

export interface SheetAgent {
  name: string;
  title: string | null;
  brokerage: string | null;
  brokerageLogo: string | null;
  avatar: string | null;
  phone: string | null;
  /** "License #123456 (TX)" */
  license: string | null;
}

export interface SheetOpenHouse {
  /** "Saturday, November 14" */
  day: string;
  /** "1:00–3:00 PM" */
  time: string;
  address: string;
  cityLine: string;
  price: string;
  /** "3 bed", "2 bath", "1,850 sq ft" */
  facts: string[];
  notes: string | null;
  photo: string | null;
}

interface SheetProps {
  openHouse: SheetOpenHouse;
  agent: SheetAgent;
  qrUrl: string;
}

function Sheet({ children }: { children: ReactNode }) {
  return (
    <article
      className="print-sheet flex flex-col overflow-hidden bg-white text-gray-950 [&_p]:mb-0"
      // A hair under the page: at exactly 11in a browser may add a blank page.
      style={{ width: SHEET_WIDTH_PX, height: SHEET_HEIGHT_PX - 2 }}
    >
      {children}
    </article>
  );
}

function AgentLine({ agent, large }: { agent: SheetAgent; large?: boolean }) {
  return (
    <div className="flex shrink-0 items-center gap-5 border-t-2 border-gray-950 pt-5">
      {agent.avatar && !large && (
        <img src={agent.avatar} alt="" className="h-20 w-20 shrink-0 rounded-full object-cover" />
      )}
      <div className="min-w-0 flex-1">
        <p className={large ? 'text-[34px] font-bold leading-tight' : 'text-[24px] font-bold'}>
          {agent.name}
        </p>
        <p className={large ? 'text-[22px] leading-snug' : 'text-[16px] leading-snug'}>
          {[agent.title, agent.brokerage].filter(Boolean).join(', ')}
        </p>
        {agent.license && (
          <p className={large ? 'text-[16px] text-gray-700' : 'text-[14px] text-gray-700'}>
            {agent.license}
          </p>
        )}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-2">
        {agent.brokerageLogo && (
          <img src={agent.brokerageLogo} alt="" className="max-h-14 max-w-[200px] object-contain" />
        )}
        {agent.phone && (
          <p className={large ? 'text-[34px] font-bold' : 'text-[24px] font-bold'}>{agent.phone}</p>
        )}
      </div>
    </div>
  );
}

function EqualHousingLine() {
  return (
    <p className="mt-4 flex shrink-0 items-center gap-2 text-[13px] text-gray-700">
      <EqualHousingMark loading="eager" className="h-12 w-12 p-0" />
      Equal Housing Opportunity
    </p>
  );
}

export function OpenHouseFlyer({ openHouse: oh, agent, qrUrl }: SheetProps) {
  return (
    <Sheet>
      {oh.photo && <img src={oh.photo} alt="" className="min-h-0 w-full flex-1 object-cover" />}
      <div
        className={`flex flex-col px-12 pb-8 ${oh.photo ? 'shrink-0 pt-8' : 'min-h-0 flex-1 pt-14'}`}
      >
        <div className={`flex gap-10 ${oh.photo ? 'pb-8' : 'min-h-0 flex-1'}`}>
          <div className="min-w-0 flex-1">
            <h1
              className={`font-bold leading-none tracking-[-0.03em] ${oh.photo ? 'text-[60px]' : 'text-[104px]'}`}
            >
              Open house
            </h1>
            <p
              className={`mt-4 font-semibold leading-tight ${oh.photo ? 'text-[28px]' : 'text-[40px]'}`}
            >
              {oh.day}
              <br />
              {oh.time}
            </p>
            <p
              className={`mt-5 line-clamp-3 font-semibold leading-tight ${oh.photo ? 'text-[24px]' : 'text-[34px]'}`}
            >
              {oh.address}
            </p>
            <p className="text-[18px] text-gray-800">{oh.cityLine}</p>
            <p className="mt-3 text-[18px]">
              {oh.price && <span className="mr-4 text-[24px] font-bold">{oh.price}</span>}
              {oh.facts.join(', ')}
            </p>
            {oh.notes && (
              <p
                className={`mt-3 text-[15px] leading-snug text-gray-800 ${oh.photo ? 'line-clamp-3' : 'line-clamp-6'}`}
              >
                {oh.notes}
              </p>
            )}
          </div>
          <div className="w-[190px] shrink-0 text-center">
            <QRCodeSVG value={qrUrl} size={190} level="M" />
            <p className="mt-3 text-[16px] font-semibold leading-snug">
              Scan for photos and details
            </p>
          </div>
        </div>
        <AgentLine agent={agent} />
        <EqualHousingLine />
      </div>
    </Sheet>
  );
}

export function OpenHouseSign({ openHouse: oh, agent, qrUrl }: SheetProps) {
  return (
    <Sheet>
      <div className="flex min-h-0 flex-1 flex-col px-14 pb-10 pt-14">
        <h1 className="whitespace-nowrap text-center text-[120px] font-bold leading-none tracking-[-0.04em]">
          Open house
        </h1>
        <p className="mt-6 whitespace-nowrap text-center text-[42px] font-semibold leading-tight">
          {oh.day}
          <br />
          {oh.time}
        </p>
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center py-8">
          <QRCodeSVG value={qrUrl} size={340} level="M" className="max-h-[340px] min-h-0 flex-1" />
          <p className="mt-5 text-[46px] font-bold leading-none">Scan to sign in</p>
          <p className="mt-3 line-clamp-2 shrink-0 text-center text-[24px] leading-tight text-gray-800">
            {oh.address}
          </p>
        </div>
        <AgentLine agent={agent} large />
        <EqualHousingLine />
      </div>
    </Sheet>
  );
}
