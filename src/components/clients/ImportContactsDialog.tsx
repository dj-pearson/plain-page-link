/**
 * Import past clients from a CSV file (US-700): choose the file, match its
 * columns, review what will be added and how it fits the plan, import.
 *
 * Rows that are not added end up in a file the agent can download, fix and
 * import again. People already in Clients are skipped, so running the same
 * file twice is safe, and the copy says so.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Download, Upload } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { useTouchDefaults } from '@/hooks/useTouchDefaults';
import { RELATIONSHIPS, type ContactRelationship } from '@/hooks/useContacts';
import { useImportContacts } from '@/hooks/useImportContacts';
import { usePlanUsage } from '@/hooks/usePlanUsage';
import { UPGRADE_PATH } from '@/lib/planLimits';
import {
  buildRejectsCsv,
  checkFile,
  decodeCsv,
  downloadCsv,
  hasNameColumn,
  IMPORT_FIELD_LABELS,
  matchColumns,
  MAX_FILE_BYTES,
  MAX_FILE_ROWS,
  readContactsCsv,
  TEMPLATE_CSV,
  type ColumnMapping,
  type DateOrder,
  type ImportContact,
  type ImportOutcome,
  type ParsedFile,
  type RejectedRow,
} from '@/lib/contactCsvImport';

const SELECT_CLASS =
  'h-11 w-full min-w-0 rounded-md border border-gray-300 bg-white px-3 text-base text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 sm:text-sm';
const PREVIEW_ROWS = 5;
const PROBLEM_ROWS = 5;

type Step = 'upload' | 'match' | 'review' | 'importing' | 'done';

const STEP_TITLES: Record<Step, string> = {
  upload: 'Import clients from a spreadsheet',
  match: 'Match your columns',
  review: 'Check before importing',
  importing: 'Importing your clients',
  done: 'Import finished',
};

const people = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'person' : 'people'}`;
const rowsCount = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'row' : 'rows'}`;

/** "May 14, 1980", or "May 14" when the year is not known. Read as written, no time zone. */
function dateText(iso: string, yearKnown: boolean): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(yearKnown && { year: 'numeric' }),
  });
}

interface ImportContactsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ImportContactsDialog({ open, onOpenChange }: ImportContactsDialogProps) {
  const [step, setStep] = useState<Step>('upload');
  const [file, setFile] = useState<ParsedFile | null>(null);
  const [fileName, setFileName] = useState('');
  const [fileError, setFileError] = useState<string | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping>({});
  const [dateOrder, setDateOrder] = useState<DateOrder>('mdy');
  const [relationship, setRelationship] = useState<ContactRelationship>('past_client');
  const [processed, setProcessed] = useState(0);
  const [stopping, setStopping] = useState(false);
  const [outcome, setOutcome] = useState<ImportOutcome | null>(null);
  const stopRequested = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const importContacts = useImportContacts();

  // Each step replaces the last, so a keyboard or screen reader user starts at
  // its heading rather than on a button that is gone.
  const shownStep = useRef<Step>('upload');
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    heading.current?.focus();
  }, [step]);

  const checked = useMemo(
    () => (file ? checkFile(file, mapping, dateOrder, new Date()) : null),
    [file, mapping, dateOrder]
  );

  const reset = () => {
    setStep('upload');
    setFile(null);
    setFileName('');
    setFileError(null);
    setMapping({});
    setDateOrder('mdy');
    setOutcome(null);
    setProcessed(0);
  };

  const close = () => {
    // Closing would leave an import running with nobody to read the result.
    if (step === 'importing') return;
    onOpenChange(false);
    reset();
  };

  const readFile = async (chosen: File | undefined) => {
    if (!chosen) return;
    setFileError(null);
    if (/\.(xlsx?|numbers|ods)$/i.test(chosen.name)) {
      setFileError(
        'That is a spreadsheet file, not a CSV. Open it, choose File, then Save As or Download, and pick CSV.'
      );
      return;
    }
    if (!/\.(csv|txt)$/i.test(chosen.name)) {
      setFileError('Choose a file whose name ends in .csv.');
      return;
    }
    if (chosen.size > MAX_FILE_BYTES) {
      setFileError('That file is over 5 MB. Split it into smaller files.');
      return;
    }
    let text: string;
    try {
      text = decodeCsv(new Uint8Array(await chosen.arrayBuffer()));
    } catch {
      setFileError('That file could not be opened. Try choosing it again.');
      return;
    }
    const read = readContactsCsv(text);
    if (!read.ok) {
      setFileError(read.message);
      return;
    }
    setFile(read.file);
    setFileName(chosen.name);
    setMapping(matchColumns(read.file));
    setStep('match');
  };

  const startImport = async () => {
    if (!checked) return;
    stopRequested.current = false;
    setStopping(false);
    setProcessed(0);
    setStep('importing');
    const result = await importContacts.mutateAsync({
      rows: checked.ready.map((r) => r.row),
      relationship,
      dateOrder,
      onProgress: setProcessed,
      shouldStop: () => stopRequested.current,
    });
    setOutcome(result);
    setStep('done');
  };

  const downloadRejects = (rejected: RejectedRow[]) => {
    if (!file) return;
    const base = fileName.replace(/\.[^.]*$/, '') || 'clients';
    downloadCsv(`${base}-not-added.csv`, buildRejectsCsv(file, rejected));
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogContent className="max-w-xl content-start">
        <DialogHeader className="text-left">
          <DialogTitle ref={heading} tabIndex={-1} className="outline-none sm:leading-snug">
            {step === 'done' && outcome?.stopped ? 'Import stopped early' : STEP_TITLES[step]}
          </DialogTitle>
          <DialogDescription className="text-sm">
            {step === 'upload' &&
              'Use a CSV file from Excel, Google Sheets, your old CRM or your contacts app.'}
            {step === 'match' &&
              `${fileName} has ${rowsCount(file?.records.length ?? 0)}. We matched what we recognized; change anything that is wrong.`}
            {step === 'review' && 'Nothing has been added yet.'}
            {step === 'importing' && 'Keep this page open until it finishes.'}
            {step === 'done' && 'People already in your clients were left as they were.'}
          </DialogDescription>
        </DialogHeader>

        {step === 'upload' && <UploadStep error={fileError} onFile={(f) => void readFile(f)} />}

        {step === 'match' && file && (
          <MatchStep
            file={file}
            mapping={mapping}
            onChange={setMapping}
            onBack={reset}
            onNext={() => setStep('review')}
          />
        )}

        {step === 'review' && checked && (
          <ReviewStep
            ready={checked.ready.map((r) => r.contact)}
            problems={checked.problems}
            otherOrderDates={checked.otherOrderDates}
            hasDates={mapping.birthday !== undefined || mapping.closing_date !== undefined}
            dateOrder={dateOrder}
            onDateOrder={setDateOrder}
            relationship={relationship}
            onRelationship={setRelationship}
            onDownloadProblems={() => downloadRejects(checked.problems)}
            onBack={() => setStep('match')}
            onImport={() => void startImport()}
          />
        )}

        {step === 'importing' && checked && (
          <div className="space-y-4">
            <Progress
              value={(processed / Math.max(1, checked.ready.length)) * 100}
              aria-label="Import progress"
            />
            <p role="status" className="text-sm text-gray-700">
              {processed.toLocaleString()} of {people(checked.ready.length)} done
              {processed === 0 && '. Checking who you already have can take a moment.'}
            </p>
            <Actions>
              <Button
                variant="outline"
                disabled={stopping}
                onClick={() => {
                  stopRequested.current = true;
                  setStopping(true);
                }}
              >
                {stopping ? 'Stopping…' : 'Stop'}
              </Button>
            </Actions>
          </div>
        )}

        {step === 'done' && outcome && checked && (
          <DoneStep
            outcome={outcome}
            problems={checked.problems}
            onDownload={downloadRejects}
            onClose={close}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function Actions({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">{children}</div>
  );
}

// ---------------------------------------------------------------------------

function UploadStep({
  error,
  onFile,
}: {
  error: string | null;
  onFile: (file: File | undefined) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="space-y-5">
      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          onFile(e.dataTransfer.files[0]);
        }}
        className="rounded-lg border-2 border-dashed border-gray-300 px-4 py-8 text-center"
      >
        <input
          ref={input}
          id="contacts-csv"
          type="file"
          accept=".csv,text/csv"
          aria-label="CSV file"
          className="hidden"
          onChange={(e) => {
            onFile(e.target.files?.[0]);
            // So choosing the same, now corrected, file again is noticed.
            e.target.value = '';
          }}
        />
        <Button onClick={() => input.current?.click()}>
          <Upload className="mr-2 h-4 w-4" aria-hidden="true" />
          Choose a CSV file
        </Button>
        <p className="mt-3 text-sm text-gray-600">
          Up to {MAX_FILE_ROWS.toLocaleString()} people at a time.
          <span className="hidden sm:inline"> You can also drop the file here.</span>
        </p>
      </div>

      {error && (
        <p role="alert" className="flex gap-2 text-sm text-red-700">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {error}
        </p>
      )}

      <div className="space-y-2 text-sm text-gray-700">
        <p>
          The first row should be the column names. Only a name is needed; email, phone, birthday,
          closing date, tags, address and notes come along when you have them.
        </p>
        <p>No spreadsheet yet? Start from ours and replace the two example rows.</p>
        <Button
          variant="outline"
          onClick={() => downloadCsv('client-import-template.csv', TEMPLATE_CSV)}
        >
          <Download className="mr-2 h-4 w-4" aria-hidden="true" />
          Download the template
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function MatchStep({
  file,
  mapping,
  onChange,
  onBack,
  onNext,
}: {
  file: ParsedFile;
  mapping: ColumnMapping;
  onChange: (mapping: ColumnMapping) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  const ready = hasNameColumn(mapping);
  const example = (column: number | undefined) =>
    column === undefined ? '' : (file.records.find((r) => r.cells[column])?.cells[column] ?? '');

  return (
    <div className="space-y-4">
      <div className="space-y-3">
        {IMPORT_FIELD_LABELS.map(({ field, label }) => {
          const id = `import-column-${field}`;
          const sample = example(mapping[field]);
          return (
            <div
              key={field}
              className="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1"
            >
              <Label htmlFor={id}>{label}</Label>
              <select
                id={id}
                className={SELECT_CLASS}
                value={mapping[field] ?? ''}
                aria-describedby={sample ? `${id}-sample` : undefined}
                onChange={(e) => {
                  const next = { ...mapping };
                  if (e.target.value === '') delete next[field];
                  else next[field] = Number(e.target.value);
                  onChange(next);
                }}
              >
                <option value="">Not in my file</option>
                {file.headers.map((header, i) => (
                  <option key={i} value={i}>
                    {header || `Column ${i + 1}`}
                  </option>
                ))}
              </select>
              {sample && (
                <p
                  id={`${id}-sample`}
                  className="col-start-2 truncate text-xs text-gray-600"
                >{`For example: ${sample}`}</p>
              )}
            </div>
          );
        })}
      </div>
      {!ready && (
        <p role="alert" className="text-sm text-red-700">
          Choose the column that holds people&apos;s names.
        </p>
      )}
      <Actions>
        <Button variant="outline" onClick={onBack}>
          Choose another file
        </Button>
        <Button onClick={onNext} disabled={!ready}>
          Continue
        </Button>
      </Actions>
    </div>
  );
}

// ---------------------------------------------------------------------------

/** What the plan allows, said before anything is added. */
function PlanRoom({ count }: { count: number }) {
  const { plan, status, isLoading } = usePlanUsage();
  if (!plan) {
    return (
      <p className="text-sm text-gray-700">
        {isLoading
          ? "Checking your plan's client limit…"
          : "We could not check your plan's client limit. If the file does not fit, the import stops at the limit and lists who was left out."}
      </p>
    );
  }
  const { limit, used } = status('contacts');
  if (limit === -1) return null;
  const room = Math.max(0, limit - used);
  const have = `Your plan includes ${limit.toLocaleString()} clients and you have ${used.toLocaleString()}`;
  if (count <= room) {
    return <p className="text-sm text-gray-700">{`${have}, so everyone here fits.`}</p>;
  }
  return (
    <div className="space-y-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
      <p className="font-medium">
        {room === 0
          ? 'Your plan has no room for more clients'
          : `Room for ${room.toLocaleString()} more ${room === 1 ? 'person' : 'people'}`}
      </p>
      <p>
        {room === 0
          ? `${have}.`
          : `${have}. We add new people in the order of your file until it is full, and put the rest in a file you can import after upgrading. People you already have do not count.`}
      </p>
      <Link
        to={UPGRADE_PATH}
        className="inline-flex min-h-[44px] items-center font-medium underline underline-offset-4 sm:min-h-0"
      >
        See plans
      </Link>
    </div>
  );
}

function ReviewStep(props: {
  ready: ImportContact[];
  problems: RejectedRow[];
  otherOrderDates: number;
  hasDates: boolean;
  dateOrder: DateOrder;
  onDateOrder: (order: DateOrder) => void;
  relationship: ContactRelationship;
  onRelationship: (value: ContactRelationship) => void;
  onDownloadProblems: () => void;
  onBack: () => void;
  onImport: () => void;
}) {
  const { ready, problems, dateOrder } = props;
  const { plan, canAdd, isLoading } = usePlanUsage();
  const blocked = ready.length === 0 || (!plan && isLoading) || !canAdd('contacts');

  return (
    <div className="space-y-5">
      <div className="space-y-3">
        <p className="text-base font-medium text-gray-900">
          {people(ready.length)} ready to import
          {problems.length > 0 && `, ${rowsCount(problems.length)} with a problem`}
        </p>
        <PlanRoom count={ready.length} />
        <p className="text-sm text-gray-700">
          Anyone with the same email or phone as a client you already have is skipped, so you can
          safely import the same file again.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="import-relationship">Add them as</Label>
          <select
            id="import-relationship"
            className={SELECT_CLASS}
            value={props.relationship}
            onChange={(e) => props.onRelationship(e.target.value as ContactRelationship)}
          >
            {RELATIONSHIPS.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </div>
        {props.hasDates && (
          <div className="space-y-1.5">
            <Label htmlFor="import-date-order">Dates in this file are</Label>
            <select
              id="import-date-order"
              className={SELECT_CLASS}
              value={dateOrder}
              onChange={(e) => props.onDateOrder(e.target.value as DateOrder)}
            >
              <option value="mdy">Month first, like 5/14/1980</option>
              <option value="dmy">Day first, like 14/5/1980</option>
            </select>
          </div>
        )}
      </div>

      {props.otherOrderDates > 0 && (
        <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          {dateOrder === 'mdy'
            ? 'Some dates in this file have the day first. If they all do, change the setting above to "Day first", or dates like 5/6 will be read as May 6.'
            : 'Some dates in this file have the month first. If they all do, change the setting above to "Month first", or dates like 5/6 will be read as June 5.'}
        </p>
      )}

      {ready.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-medium text-gray-900">
            {ready.length > PREVIEW_ROWS ? `The first ${PREVIEW_ROWS}` : 'How they will look'}
          </h3>
          <ul className="divide-y divide-gray-200 border-y border-gray-200" aria-label="Preview">
            {ready.slice(0, PREVIEW_ROWS).map((contact, i) => (
              <PreviewItem key={i} contact={contact} />
            ))}
          </ul>
          {props.hasDates && (
            <p className="text-xs text-gray-600">
              A past closing date is saved as a home anniversary, so you hear about it every year.
            </p>
          )}
        </div>
      )}

      {problems.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-medium text-gray-900">
            {rowsCount(problems.length)} will be left out
          </h3>
          <ul className="space-y-1 text-sm text-gray-700">
            {problems.slice(0, PROBLEM_ROWS).map((p) => (
              <li key={p.row} className="break-words">
                <span className="font-medium text-gray-900">Row {p.row}:</span> {p.reason}
              </li>
            ))}
            {problems.length > PROBLEM_ROWS && <li>and {problems.length - PROBLEM_ROWS} more</li>}
          </ul>
          <Button variant="outline" onClick={props.onDownloadProblems}>
            <Download className="mr-2 h-4 w-4" aria-hidden="true" />
            Download these rows
          </Button>
        </div>
      )}

      <Actions>
        <Button variant="outline" onClick={props.onBack}>
          Back
        </Button>
        <Button onClick={props.onImport} disabled={blocked}>
          Import {people(ready.length)}
        </Button>
      </Actions>
    </div>
  );
}

function PreviewItem({ contact }: { contact: ImportContact }) {
  const details = [
    contact.email,
    contact.phone,
    [contact.address, contact.city, contact.state, contact.zip_code].filter(Boolean).join(', '),
    ...contact.key_dates.map((d) => `${d.label} ${dateText(d.event_date, d.year_known)}`),
    contact.tags.length > 0 ? `Tags: ${contact.tags.join(', ')}` : '',
    contact.notes,
  ].filter(Boolean);
  return (
    <li className="py-2 text-sm">
      <p className="font-medium text-gray-900">
        {[contact.first_name, contact.last_name].filter(Boolean).join(' ')}
      </p>
      {details.length > 0 && (
        <p className="line-clamp-3 break-words text-gray-600">{details.join(' · ')}</p>
      )}
    </li>
  );
}

// ---------------------------------------------------------------------------

function DoneStep({
  outcome,
  problems,
  onDownload,
  onClose,
}: {
  outcome: ImportOutcome;
  problems: RejectedRow[];
  onDownload: (rejected: RejectedRow[]) => void;
  onClose: () => void;
}) {
  const { defaults: touchDefaults } = useTouchDefaults();
  const left = [...problems, ...outcome.notAdded];
  const others = left.length - outcome.duplicates - outcome.overLimit;
  const ok = !outcome.stopped;
  return (
    <div className="space-y-4">
      <div className="flex gap-3" role="status">
        {ok ? (
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-green-700" aria-hidden="true" />
        ) : (
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" aria-hidden="true" />
        )}
        <div className="space-y-1 text-sm text-gray-700">
          <p className="text-base font-medium text-gray-900">{people(outcome.added)} added</p>
          {outcome.added > 0 && touchDefaults && (
            <p>
              Reminders to check in with them will come a few at a time. Choose how often under
              Staying in touch in{' '}
              <Link to="/dashboard/settings" className="font-medium underline underline-offset-4">
                Settings
              </Link>
              .
            </p>
          )}
          {outcome.duplicates > 0 && (
            <p>{people(outcome.duplicates)} skipped: already a client, or in the file twice</p>
          )}
          {outcome.overLimit > 0 && (
            <p>
              {people(outcome.overLimit)} left out: your plan&apos;s client limit is reached.{' '}
              <Link to={UPGRADE_PATH} className="font-medium underline underline-offset-4">
                See plans
              </Link>
            </p>
          )}
          {others > 0 && (
            <p>
              {rowsCount(others)} {ok ? 'left out because of a problem' : 'not imported'}
            </p>
          )}
          {outcome.stopped === 'by_error' && (
            <p>
              We lost contact with the server or it could not finish. Wait a minute and import the
              same file again; the people already added are skipped.
            </p>
          )}
          {outcome.stopped === 'by_agent' && (
            <p>Import the same file again to finish; the people already added are skipped.</p>
          )}
        </div>
      </div>
      {left.length > 0 && (
        <div className="space-y-2">
          <Button variant="outline" onClick={() => onDownload(left)}>
            <Download className="mr-2 h-4 w-4" aria-hidden="true" />
            Download the {rowsCount(left.length)} not added
          </Button>
          <p className="text-sm text-gray-600">
            Each row says why. Fix them in the file and import it the same way.
          </p>
        </div>
      )}
      <Actions>
        <Button onClick={onClose}>Done</Button>
      </Actions>
    </div>
  );
}
