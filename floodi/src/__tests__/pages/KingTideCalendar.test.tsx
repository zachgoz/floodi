import React from 'react';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { KingTideCalendar } from 'src/pages/KingTideCalendar';
import { clearAnnualHiLoCache } from 'src/utils/kingTideCalendar';
import type { ChallengerOutlookDocument } from 'src/components/dashboard/useChallengerOutlook';

const mockChallenger: ChallengerOutlookDocument = {
  challengerId: 'timesfm-3',
  locationId: 'carolina-beach',
  generatedAt: '2026-12-13T12:00:00.000Z',
  expiresAt: '2026-12-13T13:00:00.000Z',
  status: 'available',
  engine: 'bigquery-ai-forecast',
  horizonSteps: 1008,
  thresholdFt: 5.6,
  peak: null,
  covariatesUsed: [],
  points: [
    { t: '2026-12-25T12:30:00.000Z', totalFt: 5.45, tideFt: 4.9, residualFt: 0.55, lowerFt: 4.3, upperFt: 6.6 },
    { t: '2026-12-25T13:00:00.000Z', totalFt: 5.62, tideFt: 5.05, residualFt: 0.57, lowerFt: 4.4, upperFt: 6.84 },
    { t: '2026-12-25T14:00:00.000Z', totalFt: 5.75, tideFt: 5.18, residualFt: 0.57, lowerFt: 4.52, upperFt: 6.99 },
    { t: '2026-12-25T15:00:00.000Z', totalFt: 5.61, tideFt: 5.04, residualFt: 0.57, lowerFt: 4.4, upperFt: 6.82 },
    { t: '2026-12-25T15:30:00.000Z', totalFt: 5.35, tideFt: 4.8, residualFt: 0.55, lowerFt: 4.2, upperFt: 6.5 },
  ],
};

vi.mock('src/components/dashboard/useChallengerOutlook', () => ({
  useChallengerOutlook: () => ({
    challenger: mockChallenger,
    loading: false,
    refresh: vi.fn(),
  }),
}));

function buildYearMockPredictions(year: number) {
  const preds: Array<{ t: string; v: string; type: string }> = [];
  for (let m = 0; m < 12; m++) {
    const dim = new Date(Date.UTC(year, m + 1, 0)).getUTCDate();
    for (let d = 1; d <= dim; d++) {
      const mm = String(m + 1).padStart(2, '0');
      const dd = String(d).padStart(2, '0');
      let v = 4.2;
      if (m === 11 && d >= 23 && d <= 26) v = d === 24 ? 5.25 : 5.15; // Christmas 2026 King Tide
      if (m === 10 && d >= 23 && d <= 26) v = 5.45; // Thanksgiving 2026 King Tide (Nov 24 Full Moon + Nov 25 Perigee)
      if (m === 9 && d >= 1 && d <= 4) v = 5.50; // Oct 1-4 2027 King Tide
      if (m === 9 && d >= 15 && d <= 18) v = 4.95; // Higher & Lower Water event
      preds.push({ t: `${year}-${mm}-${dd} 12:00`, v: v.toFixed(3), type: 'H' });
    }
  }
  return preds;
}

const FIXED_NOW = new Date('2026-12-13T14:00:00.000Z');

describe('KingTideCalendar page', () => {
  beforeEach(() => {
    clearAnnualHiLoCache();
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders month grid with Christmas King Tide overlay, updates detail panel on day click, and toggles annual list view', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('begin_date=20251231')) {
        return new Response(JSON.stringify({ predictions: buildYearMockPredictions(2026) }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('begin_date=20261231')) {
        return new Response(JSON.stringify({ predictions: buildYearMockPredictions(2027) }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected live network request in hermetic test: ${url}`);
    });

    render(
      <MemoryRouter initialEntries={['/calendar']}>
        <KingTideCalendar now={FIXED_NOW} />
      </MemoryRouter>
    );

    // Wait for annual predictions to load and hero banner to show Christmas King Tide
    await waitFor(() => {
      expect(screen.getByText(/Dec 23 – Dec 26/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/Forecast: Minor Flood/i)).toBeInTheDocument();
    expect(screen.getByText(/5\.75 ft MLLW/i)).toBeInTheDocument();

    // Click Dec 25 cell and assert exact predicted peak, flood window, and hydrograph deep-link
    const dec25Btn = screen.getByTestId('cal-day-2026-12-25');
    fireEvent.click(dec25Btn);

    const detail = screen.getByTestId('calendar-day-detail');
    expect(detail.textContent).toContain('Friday, December 25, 2026');
    expect(detail.textContent).toContain('5.75 ft MLLW');
    expect(detail.textContent).toContain('8:00 AM – 10:00 AM ET');
    expect(detail.textContent).toContain('Duration 2h');
    const hydroLink = detail.querySelector('a[href*="/tab2?t="]');
    expect(hydroLink).not.toBeNull();

    // Switch to Annual King Tides List view and verify chronological windows render
    fireEvent.click(screen.getByRole('tab', { name: /All 2026 King Tides/i }));
    const list = screen.getByTestId('annual-king-tide-list');
    expect(list.querySelectorAll('li').length).toBeGreaterThanOrEqual(2);
    expect(list.textContent).toContain('Dec 23 – Dec 26');

    // Switch year to 2027 and verify fresh 2027 fetch happens cleanly
    fireEvent.click(screen.getByRole('button', { name: '2027' }));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByRole('tab', { name: /All 2027 King Tides/i })).toBeInTheDocument();
  });

  it('degrades gracefully when NOAA annual API fails while preserving lunar dates and retry button', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('Service unavailable', { status: 503 })
    );

    render(
      <MemoryRouter initialEntries={['/calendar']}>
        <KingTideCalendar now={FIXED_NOW} />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    // Calendar grid still renders December 2026 with lunar phases
    expect(screen.getByTestId('cal-day-2026-12-25')).toBeInTheDocument();
  });
});
