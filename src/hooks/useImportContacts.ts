/** Sends a checked spreadsheet of clients to the import-contacts function (US-700). */
import { useMutation } from '@tanstack/react-query';
import { callEdgeFunction, EdgeFunctionError } from '@/lib/edgeFunctions';
import {
  runContactImport,
  type DateOrder,
  type ImportBatchResponse,
  type ImportOutcome,
  type ImportRow,
} from '@/lib/contactCsvImport';
import { errorHandler } from '@/lib/errorHandler';
import { useInvalidateSphere } from '@/hooks/useContacts';

export interface ImportContactsInput {
  rows: ImportRow[];
  relationship: string;
  dateOrder: DateOrder;
  onProgress: (processed: number) => void;
  shouldStop: () => boolean;
}

export function useImportContacts() {
  const invalidate = useInvalidateSphere();
  return useMutation({
    mutationFn: ({ rows, ...options }: ImportContactsInput): Promise<ImportOutcome> =>
      runContactImport(rows, {
        ...options,
        // Ties a repeated request to the first, so nobody is added twice.
        importId: crypto.randomUUID(),
        send: (body) =>
          callEdgeFunction<ImportBatchResponse>('import-contacts', { body, auth: true }),
        onError: (error) =>
          // The code and status only: a message could carry somebody's details.
          errorHandler.captureException(
            new Error(
              error instanceof EdgeFunctionError
                ? `Client import stopped: ${error.status} ${error.code ?? ''}`.trim()
                : 'Client import stopped: no answer'
            ),
            { action: 'import_contacts', component: 'useImportContacts' }
          ),
      }),
    // Some of the file may be in even when the import stopped early.
    onSettled: invalidate,
  });
}
