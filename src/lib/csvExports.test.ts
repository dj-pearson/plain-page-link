import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportToCSV as exportReport } from '@/lib/analytics';
import { exportToCSV } from '@/lib/exportUtils';

/** A visitor chooses the name on a lead; the agent opens the file in a spreadsheet. */
describe('downloaded spreadsheets', () => {
  let file: Promise<string>;

  beforeEach(() => {
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    URL.createObjectURL = vi.fn((blob: Blob) => {
      file = new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.readAsText(blob);
      });
      return 'blob:test';
    }) as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => vi.restoreAllMocks());

  it('never lets a lead run as a formula', async () => {
    exportToCSV({
      title: 'Leads',
      headers: ['Name', 'Score'],
      rows: [
        ['=HYPERLINK("http://x.example","Open")', -5],
        ['Smith, "Jo"', 0],
      ],
    });
    expect((await file).split('\r\n')).toEqual([
      'Leads',
      '',
      'Name,Score',
      `"'=HYPERLINK(""http://x.example"",""Open"")",-5`,
      '"Smith, ""Jo""",0',
      '',
    ]);
  });

  it('does the same in a saved report, and keeps a zero', async () => {
    exportReport([{ name: '@SUM(1)', views: 0, note: null, quote: 'a "b"' }], 'report');
    expect((await file).split('\r\n')).toEqual([
      'name,views,note,quote',
      `'@SUM(1),0,,"a ""b"""`,
      '',
    ]);
  });
});
