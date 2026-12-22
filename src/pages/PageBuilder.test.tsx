/**
 * US-671: leaving the page builder lost the last few seconds of edits.
 *
 * Autosave waits three seconds after the last edit. "Pages" called
 * setPage(null) at once, which cleared that timer along with the page, and
 * nothing warned on a reload or a dashboard link either.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('@/components/pageBuilder/PageList', () => ({
  PageList: () => <div>Page list</div>,
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { auth: { getUser: vi.fn() }, from: vi.fn() },
  supabaseConfig: { functionsUrl: 'https://functions.test' },
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

import { toast } from 'sonner';
import { useAuthStore } from '@/stores/useAuthStore';
import PageBuilderEditor from './PageBuilder';
import { usePageBuilderStore } from '@/stores/pageBuilderStore';
import { createNewPage } from '@/lib/pageBuilder';
import { pageSnapshot } from '@/lib/pageSnapshot';

const realSavePage = usePageBuilderStore.getState().savePage;

function openSavedPage() {
  const page = { ...createNewPage('agent-1', 'spring-listings'), id: 'page-1' };
  usePageBuilderStore.getState().setPage(page, { saved: true });
}

/** A savePage that succeeds, recording the baseline as the real one does. */
const succeedingSave = () =>
  vi.fn(async () => {
    const { page } = usePageBuilderStore.getState();
    usePageBuilderStore.setState({ lastSavedSnapshot: pageSnapshot(page) });
  });

const backButton = () => screen.getByRole('button', { name: /^pages$/i });

describe('PageBuilder editor: unsaved edits (US-671)', () => {
  beforeEach(() => {
    usePageBuilderStore.getState().resetBuilder();
    usePageBuilderStore.setState({ savePage: realSavePage });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('says nothing is pending for a page just opened', () => {
    openSavedPage();
    render(<PageBuilderEditor />);
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  it('marks an edit as unsaved until it is written', () => {
    openSavedPage();
    render(<PageBuilderEditor />);
    fireEvent.change(screen.getByLabelText('Page title'), { target: { value: 'Open house' } });
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
  });

  it('saves pending edits before going back to the page list', async () => {
    openSavedPage();
    const savePage = succeedingSave();
    usePageBuilderStore.setState({ savePage });
    render(<PageBuilderEditor />);

    fireEvent.change(screen.getByLabelText('Page title'), { target: { value: 'Open house' } });
    fireEvent.click(backButton());

    await waitFor(() => expect(usePageBuilderStore.getState().page).toBeNull());
    expect(savePage).toHaveBeenCalledTimes(1);
  });

  it('asks before discarding edits that could not be saved, and stays if told to', async () => {
    openSavedPage();
    usePageBuilderStore.setState({
      savePage: vi.fn().mockRejectedValue(new Error('network down')),
    });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<PageBuilderEditor />);

    fireEvent.change(screen.getByLabelText('Page title'), { target: { value: 'Open house' } });
    fireEvent.click(backButton());

    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(usePageBuilderStore.getState().page?.title).toBe('Open house');
  });

  it('goes straight back when nothing is pending', async () => {
    openSavedPage();
    const savePage = vi.fn();
    usePageBuilderStore.setState({ savePage });
    render(<PageBuilderEditor />);

    fireEvent.click(backButton());

    await waitFor(() => expect(usePageBuilderStore.getState().page).toBeNull());
    expect(savePage).not.toHaveBeenCalled();
  });

  it('warns on reload or tab close while an edit is pending', () => {
    openSavedPage();
    render(<PageBuilderEditor />);
    fireEvent.change(screen.getByLabelText('Page title'), { target: { value: 'Open house' } });

    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
});

describe('PageBuilder editor: leaving without a click on Save (US-682)', () => {
  const realFlush = usePageBuilderStore.getState().flushPendingEdits;
  let flushPendingEdits: ReturnType<typeof vi.fn<() => Promise<boolean>>>;

  beforeEach(() => {
    flushPendingEdits = vi.fn<() => Promise<boolean>>().mockResolvedValue(true);
    usePageBuilderStore.getState().resetBuilder();
    usePageBuilderStore.setState({ flushPendingEdits });
    openSavedPage();
  });
  afterEach(() => {
    usePageBuilderStore.setState({ flushPendingEdits: realFlush });
    vi.restoreAllMocks();
  });

  it('saves when the tab is hidden, and when it is closed', () => {
    render(<PageBuilderEditor />);
    const state = vi.spyOn(document, 'visibilityState', 'get');
    state.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(flushPendingEdits).not.toHaveBeenCalled();

    state.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(flushPendingEdits).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new Event('pagehide'));
    expect(flushPendingEdits).toHaveBeenCalledTimes(2);
  });

  it('saves on browser back, and says so when that did not work', async () => {
    useAuthStore.setState({ user: { id: 'agent-1' } as never });
    flushPendingEdits.mockResolvedValue(false);
    const { unmount } = render(<PageBuilderEditor />);
    fireEvent.change(screen.getByLabelText('Page title'), { target: { value: 'Open house' } });
    unmount();

    expect(flushPendingEdits).toHaveBeenCalled();
    await waitFor(() => expect(toast.warning).toHaveBeenCalled());
    // Still there to finish.
    expect(usePageBuilderStore.getState().page?.title).toBe('Open house');
  });

  it('stops autosaving over another tab, and says why', () => {
    vi.useFakeTimers();
    const savePage = vi.fn().mockResolvedValue(undefined);
    usePageBuilderStore.setState({ savePage, savedElsewhere: true });
    render(<PageBuilderEditor />);
    fireEvent.change(screen.getByLabelText('Page title'), { target: { value: 'Open house' } });
    vi.advanceTimersByTime(10_000);
    vi.useRealTimers();

    expect(savePage).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('another tab');
  });
});
