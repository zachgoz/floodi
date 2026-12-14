import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { IonContent, IonHeader, IonIcon, IonPage, IonTitle, IonToolbar } from '@ionic/react';
import {
  calendarOutline,
  chevronBackOutline,
  chevronForwardOutline,
  downloadOutline,
  listOutline,
  waterOutline,
} from 'ionicons/icons';
import { DEFAULT_LOCATION_ID, LOCATIONS } from 'src/constants/locations';
import { useSettingsStorage } from 'src/components/Tab2/hooks/useSettingsStorage';
import { useAnnualTideCalendar } from 'src/hooks/useAnnualTideCalendar';
import { toEtDateKey } from 'src/utils/lunarEphemeris';
import {
  buildKingTideIcs,
  type CalendarDayModel,
  type CalendarFloodSeverity,
  type KingTideWindow,
} from 'src/utils/kingTideCalendar';
import 'src/components/calendar/KingTideCalendar.css';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const BADGE_LABELS: Record<CalendarDayModel['badgeLevel'], string> = {
  extreme: 'Extreme Flood',
  major: 'Major Flood',
  moderate: 'Moderate Flood',
  minor: 'Minor Flood',
  watch: 'Flood Watch',
  king_tide: 'King Tide',
  higher_lower: 'Higher & Lower Water',
  normal: 'Normal Tide',
};

const SHORT_CELL_TAG: Record<CalendarDayModel['badgeLevel'], string> = {
  extreme: 'Extreme',
  major: 'Major',
  moderate: 'Mod',
  minor: 'Flood',
  watch: 'Watch',
  king_tide: 'King',
  higher_lower: 'Hi/Lo',
  normal: '',
};

function formatEtTime(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: 'numeric',
    minute: '2-digit',
  }).format(d);
}

function formatFullDate(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return dateKey;
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

function formatShortRange(startKey: string, endKey: string): string {
  const fmt = (k: string) => {
    const [y, m, d] = k.split('-').map(Number);
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      month: 'short',
      day: 'numeric',
    }).format(new Date(Date.UTC(y, m - 1, d)));
  };
  return startKey === endKey ? fmt(startKey) : `${fmt(startKey)} – ${fmt(endKey)}`;
}

function formatDuration(mins: number): string {
  if (!Number.isFinite(mins) || mins <= 0) return '';
  const h = Math.floor(mins / 60);
  const m = Math.round(mins % 60);
  if (h <= 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function getMoonCellGlyph(day: CalendarDayModel): string {
  const fullEv = day.moon.events.find(e => e.type === 'full_moon');
  const newEv = day.moon.events.find(e => e.type === 'new_moon');
  const hasPerigee = day.moon.events.some(e => e.type === 'perigee');
  if (fullEv?.isSupermoon) return '🌕✶';
  if (newEv?.isSupermoon) return '🌑✶';
  if (fullEv && hasPerigee) return '🌕✦';
  if (newEv && hasPerigee) return '🌑✦';
  if (fullEv) return '🌕';
  if (newEv) return '🌑';
  if (hasPerigee) return '✦';
  return '';
}

function daysUntilDateKey(targetKey: string, todayKey: string): number {
  const t1 = Date.parse(`${todayKey}T12:00:00Z`);
  const t2 = Date.parse(`${targetKey}T12:00:00Z`);
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return 0;
  return Math.round((t2 - t1) / 86_400_000);
}

function severityPillClass(
  sev: CalendarFloodSeverity,
  kind: KingTideWindow['kind'] = 'king_tide'
): CalendarDayModel['badgeLevel'] {
  if (sev !== 'none') return sev;
  if (kind === 'higher_lower') return 'higher_lower';
  return 'king_tide';
}

export interface KingTideCalendarProps {
  /** Optional clock override for deterministic testing */
  now?: Date;
}

export const KingTideCalendar: React.FC<KingTideCalendarProps> = ({ now }) => {
  const { config } = useSettingsStorage();
  const location = LOCATIONS[config.locationId] ?? LOCATIONS[DEFAULT_LOCATION_ID];

  const todayKey = useMemo(() => toEtDateKey(now ?? new Date()), [now]);
  const currentYear = Number(todayKey.slice(0, 4)) || (now ?? new Date()).getFullYear();
  const currentMonth = (Number(todayKey.slice(5, 7)) || 1) - 1;
  const availableYears = useMemo(() => [currentYear, currentYear + 1], [currentYear]);

  const [selectedYear, setSelectedYear] = useState<number>(currentYear);
  const [activeMonth, setActiveMonth] = useState<number>(currentMonth);
  const [selectedDateKey, setSelectedDateKey] = useState<string>(todayKey);
  const [viewMode, setViewMode] = useState<'month' | 'year'>('month');
  const [listFilter, setListFilter] = useState<'king' | 'all'>('king');

  const { model, loading, error, retry } = useAnnualTideCalendar(location.id, selectedYear, now);

  // Keep selectedDateKey valid when switching year
  useEffect(() => {
    if (selectedDateKey.startsWith(`${selectedYear}-`)) return;
    if (selectedYear === currentYear) {
      setSelectedDateKey(todayKey);
      setActiveMonth(currentMonth);
    } else {
      const firstWindow = model.kingTideWindows[0];
      if (firstWindow) {
        setSelectedDateKey(firstWindow.peakAstroDateKey);
        setActiveMonth(Number(firstWindow.peakAstroDateKey.slice(5, 7)) - 1);
      } else {
        setSelectedDateKey(`${selectedYear}-01-01`);
        setActiveMonth(0);
      }
    }
  }, [selectedYear, selectedDateKey, currentYear, currentMonth, todayKey, model.kingTideWindows]);

  const monthDays = useMemo(
    () => model.orderedDays.filter(d => d.month === activeMonth),
    [model.orderedDays, activeMonth]
  );

  const leadingEmptyCells = useMemo(() => {
    return new Date(Date.UTC(selectedYear, activeMonth, 1)).getUTCDay();
  }, [selectedYear, activeMonth]);

  const selectedDay: CalendarDayModel | null =
    model.daysByKey[selectedDateKey] ?? monthDays[0] ?? null;

  const jumpToDateKey = (dateKey: string) => {
    const [y, m] = dateKey.split('-').map(Number);
    if (y && y !== selectedYear) setSelectedYear(y);
    if (m) setActiveMonth(m - 1);
    setSelectedDateKey(dateKey);
    setViewMode('month');
  };

  const handleStepMonth = (delta: number) => {
    let nextMonth = activeMonth + delta;
    let nextYear = selectedYear;
    if (nextMonth < 0) {
      if (selectedYear > availableYears[0]) {
        nextMonth = 11;
        nextYear = selectedYear - 1;
      } else {
        return;
      }
    } else if (nextMonth > 11) {
      if (selectedYear < availableYears[availableYears.length - 1]) {
        nextMonth = 0;
        nextYear = selectedYear + 1;
      } else {
        return;
      }
    }
    setSelectedYear(nextYear);
    setActiveMonth(nextMonth);
    const firstKey = `${nextYear}-${String(nextMonth + 1).padStart(2, '0')}-01`;
    setSelectedDateKey(firstKey);
  };

  const handleExportIcs = (day: CalendarDayModel) => {
    const ics = buildKingTideIcs(day, `${location.name}, ${location.state}`);
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `floodcast-${location.id}-${day.dateKey}.ics`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const nextWin: KingTideWindow | null = model.nextKingTideWindow;
  const daysUntilNext = nextWin ? daysUntilDateKey(nextWin.startDateKey, todayKey) : null;

  return (
    <IonPage>
      <IonHeader>
        <IonToolbar>
          <div className="ktc-toolbar-row">
            <IonTitle className="ktc-toolbar-title">
              King Tide Calendar · {location.name}
            </IonTitle>
            <div className="ktc-year-pills" role="group" aria-label="Select year">
              {availableYears.map(yr => (
                <button
                  key={yr}
                  type="button"
                  className={`ktc-year-pill ${selectedYear === yr ? 'is-active' : ''}`}
                  aria-pressed={selectedYear === yr}
                  onClick={() => setSelectedYear(yr)}
                >
                  {yr}
                </button>
              ))}
            </div>
          </div>
        </IonToolbar>
      </IonHeader>

      <IonContent fullscreen>
        <main className="ktc-page" aria-label="King Tide and Lunar Calendar">
          {error && (
            <div className="ktc-error-banner" role="alert">
              <span>Could not load full-year NOAA predictions ({error}). Lunar events & live 21-day overlay remain active.</span>
              <button type="button" className="ktc-btn-secondary" onClick={retry}>
                Retry
              </button>
            </div>
          )}

          {/* Hero Next King Tide Window */}
          {nextWin && (
            <section className="ktc-card ktc-hero" aria-label="Next King Tide window">
              <div className="ktc-hero-top">
                <span className="ktc-eyebrow">
                  {daysUntilNext !== null && daysUntilNext <= 0
                    ? 'Active King Tide Window'
                    : daysUntilNext !== null && daysUntilNext > 0
                    ? `Next King Tide · In ${daysUntilNext} ${daysUntilNext === 1 ? 'day' : 'days'}`
                    : `Upcoming ${selectedYear} King Tide`}
                </span>
                <span className={`ktc-pill ${severityPillClass(nextWin.highestSeverity, nextWin.kind)}`}>
                  {nextWin.highestSeverity !== 'none'
                    ? `Forecast: ${BADGE_LABELS[nextWin.highestSeverity]}`
                    : 'Astronomical King Tide'}
                </span>
              </div>

              <h1 className="ktc-hero-title">
                {formatShortRange(nextWin.startDateKey, nextWin.endDateKey)} ({nextWin.dayCount}{' '}
                {nextWin.dayCount === 1 ? 'day' : 'days'})
              </h1>

              <div className="ktc-hero-meta">
                <span>
                  Lunar cycle: <strong>{nextWin.lunarAlignmentLabel}</strong>
                </span>
                <span>
                  Astro peak: <strong>{nextWin.peakAstroFt.toFixed(2)} ft</strong>
                </span>
                {nextWin.peakForecastFt !== null && (
                  <span>
                    Live FloodCast peak: <strong>{nextWin.peakForecastFt.toFixed(2)} ft MLLW</strong>
                  </span>
                )}
              </div>

              <div className="ktc-hero-actions">
                <button
                  type="button"
                  className="ktc-btn-primary"
                  onClick={() => jumpToDateKey(nextWin.peakAstroDateKey)}
                >
                  Inspect peak day
                </button>
                {nextWin.hasLiveForecast && (
                  <Link
                    to={
                      model.daysByKey[nextWin.peakAstroDateKey]?.forecast
                        ? `/tab2?t=${encodeURIComponent(
                            model.daysByKey[nextWin.peakAstroDateKey].forecast!.predictedPeakAtIso
                          )}`
                        : '/tab2'
                    }
                    className="ktc-btn-secondary"
                  >
                    <IonIcon icon={waterOutline} aria-hidden="true" />
                    Open hydrograph
                  </Link>
                )}
              </div>
            </section>
          )}

          {/* View Mode Switcher */}
          <div className="ktc-view-switch" role="tablist" aria-label="Calendar view mode">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'month'}
              className={`ktc-view-btn ${viewMode === 'month' ? 'is-active' : ''}`}
              onClick={() => setViewMode('month')}
            >
              <IonIcon icon={calendarOutline} aria-hidden="true" />
              Month Grid
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'year'}
              className={`ktc-view-btn ${viewMode === 'year' ? 'is-active' : ''}`}
              onClick={() => setViewMode('year')}
            >
              <IonIcon icon={listOutline} aria-hidden="true" />
              All {selectedYear} King Tides ({model.kingTideWindows.length})
            </button>
          </div>

          {viewMode === 'month' ? (
            <>
              <section className="ktc-card" aria-label={`${MONTH_NAMES[activeMonth]} ${selectedYear} tide calendar`}>
                <div className="ktc-month-nav">
                  <h2 className="ktc-month-label">
                    {MONTH_NAMES[activeMonth]} {selectedYear}
                  </h2>
                  <div className="ktc-nav-controls">
                    <button
                      type="button"
                      className="ktc-today-btn"
                      onClick={() => jumpToDateKey(todayKey)}
                    >
                      Today
                    </button>
                    <button
                      type="button"
                      className="ktc-icon-btn"
                      aria-label="Previous month"
                      onClick={() => handleStepMonth(-1)}
                    >
                      <IonIcon icon={chevronBackOutline} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="ktc-icon-btn"
                      aria-label="Next month"
                      onClick={() => handleStepMonth(1)}
                    >
                      <IonIcon icon={chevronForwardOutline} aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <div className="ktc-legend" aria-label="Calendar legend">
                  <span className="ktc-legend-item">
                    <span className="ktc-dot minor" /> Flood Forecast
                  </span>
                  <span className="ktc-legend-item">
                    <span className="ktc-dot watch" /> Watch
                  </span>
                  <span className="ktc-legend-item">
                    <span className="ktc-dot king" /> King Tide (Perigean Spring ≥{model.kingTideThresholdFt.toFixed(1)} ft)
                  </span>
                  <span className="ktc-legend-item">
                    <span className="ktc-dot higher-lower" /> Higher &amp; Lower Water (≥{model.higherLowerThresholdFt.toFixed(1)} ft)
                  </span>
                  <span className="ktc-legend-item">🌕 Full / 🌑 New</span>
                  <span className="ktc-legend-item">✦ Perigee / ✶ Supermoon</span>
                </div>

                <div className="ktc-weekdays" aria-hidden="true">
                  {WEEKDAYS.map(w => (
                    <span key={w}>{w}</span>
                  ))}
                </div>

                {loading && monthDays.every(d => d.maxAstroHighFt === null) ? (
                  <p className="ktc-status-note" role="status">
                    Loading {selectedYear} NOAA astronomical high tides for {location.name}…
                  </p>
                ) : (
                  <div className="ktc-grid" role="grid" aria-label={`${MONTH_NAMES[activeMonth]} ${selectedYear}`}>
                    {Array.from({ length: leadingEmptyCells }, (_, idx) => (
                      <div key={`empty-${idx}`} className="ktc-cell-empty" aria-hidden="true" />
                    ))}
                    {monthDays.map(day => {
                      const glyph = getMoonCellGlyph(day);
                      const isSelected = selectedDay?.dateKey === day.dateKey;
                      const shortTag = SHORT_CELL_TAG[day.badgeLevel];
                      return (
                        <button
                          key={day.dateKey}
                          type="button"
                          data-testid={`cal-day-${day.dateKey}`}
                          className={[
                            'ktc-cell',
                            `lvl-${day.badgeLevel}`,
                            day.isToday ? 'is-today' : '',
                            day.isPast ? 'is-past' : '',
                            isSelected ? 'is-selected' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          aria-pressed={isSelected}
                          aria-label={`${formatFullDate(day.dateKey)}, ${BADGE_LABELS[day.badgeLevel]}${
                            day.displayPeakFt !== null ? `, peak ${day.displayPeakFt.toFixed(1)} feet` : ''
                          }`}
                          onClick={() => setSelectedDateKey(day.dateKey)}
                        >
                          <div className="ktc-cell-top">
                            <span className="ktc-day-num">{day.day}</span>
                            {glyph && (
                              <span className="ktc-moon-glyph" aria-hidden="true">
                                {glyph}
                              </span>
                            )}
                          </div>
                          <div className="ktc-cell-bottom">
                            <span className="ktc-peak-val">
                              {day.displayPeakFt !== null ? `${day.displayPeakFt.toFixed(1)}'` : '—'}
                            </span>
                            {shortTag && (
                              <span className={`ktc-cell-tag ${day.badgeLevel}`}>{shortTag}</span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Selected Day Inspector */}
              {selectedDay && (
                <section
                  className="ktc-card"
                  data-testid="calendar-day-detail"
                  aria-label="Selected day details"
                >
                  <div className="ktc-detail-head">
                    <div>
                      <h3 className="ktc-detail-date">{formatFullDate(selectedDay.dateKey)}</h3>
                      <div className="ktc-detail-moon">
                        {selectedDay.moon.phaseName} ({selectedDay.moon.illuminationPct}% illuminated)
                        {selectedDay.moon.events
                          .filter(e => e.type === 'perigee')
                          .map(e => (
                            <span key={e.atIso}>
                              {' '}
                              · Lunar Perigee ({e.distanceKm?.toLocaleString()} km)
                            </span>
                          ))}
                      </div>
                    </div>
                    <span className={`ktc-pill ${selectedDay.badgeLevel}`}>
                      {BADGE_LABELS[selectedDay.badgeLevel]}
                    </span>
                  </div>

                  {selectedDay.forecast ? (
                    <>
                      <div className="ktc-metrics-grid">
                        <div className="ktc-metric-box">
                          <span>
                            {selectedDay.forecast.tier === 'operational'
                              ? 'Live Operational Forecast Peak'
                              : 'Extended 21-Day Forecast Peak'}
                          </span>
                          <strong>{selectedDay.forecast.predictedPeakFt.toFixed(2)} ft MLLW</strong>
                          <span className="ktc-metric-sub">
                            Peak at {formatEtTime(selectedDay.forecast.predictedPeakAtIso)} ET · Range{' '}
                            {selectedDay.forecast.lowerFt.toFixed(1)}–{selectedDay.forecast.upperFt.toFixed(1)} ft
                          </span>
                        </div>

                        <div className="ktc-metric-box">
                          <span>
                            {selectedDay.forecast.floodStartIso ? 'Predicted Street Flood Window' : 'Predicted Surge Anomaly'}
                          </span>
                          {selectedDay.forecast.floodStartIso && selectedDay.forecast.floodEndIso ? (
                            <>
                              <strong>
                                {formatEtTime(selectedDay.forecast.floodStartIso)} –{' '}
                                {formatEtTime(selectedDay.forecast.floodEndIso)} ET
                              </strong>
                              <span className="ktc-metric-sub">
                                Duration {formatDuration(selectedDay.forecast.floodDurationMinutes)} above{' '}
                                {model.minorThresholdFt.toFixed(1)} ft
                              </span>
                            </>
                          ) : (
                            <>
                              <strong>
                                {selectedDay.forecast.predictedSurgeFt >= 0 ? '+' : ''}
                                {selectedDay.forecast.predictedSurgeFt.toFixed(2)} ft
                              </strong>
                              <span className="ktc-metric-sub">
                                {selectedDay.forecast.primaryDriverLabel ?? 'No threshold exceedance projected'}
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    </>
                  ) : (
                    <div className="ktc-guidance">
                      {selectedDay.isKingTide ? (
                        <>
                          <strong>King Tide (Perigean Spring Tide):</strong> Astronomical high tide reaches{' '}
                          <strong>{selectedDay.maxAstroHighFt?.toFixed(2)} ft MLLW</strong> during a Lunar Perigee +
                          New/Full Moon alignment. Even modest onshore winds (+0.4–0.5 ft surge) can trigger sunny-day
                          street flooding on low-lying soundside roads.
                        </>
                      ) : selectedDay.seasonalRisk === 'higher_lower' ? (
                        <>
                          <strong>Expected Higher &amp; Lower Water Event:</strong> Astronomical high tide reaches{' '}
                          <strong>{selectedDay.maxAstroHighFt?.toFixed(2)} ft MLLW</strong>
                          {selectedDay.minAstroLowFt !== null
                            ? ` (low tide down to ${selectedDay.minAstroLowFt.toFixed(2)} ft)`
                            : ''}
                          . Elevated spring or seasonal tides can push water near the {model.minorThresholdFt.toFixed(1)}{' '}
                          ft threshold if onshore winds develop, and cause unusually low tides for docks and boating.
                        </>
                      ) : (
                        <>
                          <strong>Routine Tidal Range:</strong> Astronomical high tide peaks at{' '}
                          <strong>
                            {selectedDay.maxAstroHighFt !== null
                              ? `${selectedDay.maxAstroHighFt.toFixed(2)} ft MLLW`
                              : '—'}
                          </strong>
                          . Live FloodCast surge overlay appears automatically once a date enters the 21-day outlook
                          window.
                        </>
                      )}
                    </div>
                  )}

                  {(selectedDay.highTides.length > 0 || selectedDay.lowTides.length > 0) && (
                    <div>
                      <span className="ktc-eyebrow">Astronomical Tides ({location.name})</span>
                      <div className="ktc-tides-row">
                        {selectedDay.highTides.map(ht => (
                          <span key={ht.tIso} className="ktc-tide-chip">
                            High · {formatEtTime(ht.tIso)} ET · {ht.heightFt.toFixed(2)} ft
                          </span>
                        ))}
                        {selectedDay.lowTides.map(lt => (
                          <span key={lt.tIso} className="ktc-tide-chip is-low">
                            Low · {formatEtTime(lt.tIso)} ET · {lt.heightFt.toFixed(2)} ft
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="ktc-hero-actions">
                    {selectedDay.forecast && (
                      <Link
                        to={`/tab2?t=${encodeURIComponent(selectedDay.forecast.predictedPeakAtIso)}`}
                        className="ktc-btn-primary"
                      >
                        <IonIcon icon={waterOutline} aria-hidden="true" />
                        View on Live Hydrograph
                      </Link>
                    )}
                    <button
                      type="button"
                      className="ktc-btn-secondary"
                      onClick={() => handleExportIcs(selectedDay)}
                    >
                      <IonIcon icon={downloadOutline} aria-hidden="true" />
                      Add to Calendar (.ics)
                    </button>
                  </div>
                </section>
              )}
            </>
          ) : (
            /* Annual King Tide & Higher/Lower Water Windows List (Sunny Day Flooding-style year planner) */
            <section aria-label={`${selectedYear} King Tide windows`}>
              <div className="ktc-list-filter" role="group" aria-label="Filter annual events">
                <button
                  type="button"
                  className={`ktc-filter-chip ${listFilter === 'king' ? 'is-active' : ''}`}
                  aria-pressed={listFilter === 'king'}
                  onClick={() => setListFilter('king')}
                >
                  King Tides ({model.kingTideWindows.length})
                </button>
                <button
                  type="button"
                  className={`ktc-filter-chip ${listFilter === 'all' ? 'is-active' : ''}`}
                  aria-pressed={listFilter === 'all'}
                  onClick={() => setListFilter('all')}
                >
                  All Higher &amp; Lower Water ({model.allHighWaterWindows.length})
                </button>
              </div>

              {(listFilter === 'king' ? model.kingTideWindows : model.allHighWaterWindows).length === 0 ? (
                <div className="ktc-card">
                  <p className="ktc-status-note">
                    {loading
                      ? `Calculating ${selectedYear} King Tide windows…`
                      : `No events available for ${selectedYear}.`}
                  </p>
                </div>
              ) : (
                <ul className="ktc-window-list" data-testid="annual-king-tide-list">
                  {(listFilter === 'king' ? model.kingTideWindows : model.allHighWaterWindows).map(win => {
                    const pillCls = severityPillClass(win.highestSeverity, win.kind);
                    const pillText =
                      win.highestSeverity !== 'none'
                        ? `Forecast: ${BADGE_LABELS[win.highestSeverity]}`
                        : win.kind === 'higher_lower'
                        ? 'Higher & Lower Water'
                        : 'King Tide Window';
                    return (
                      <li
                        key={win.id}
                        className={[
                          'ktc-window-item',
                          win.isPast ? 'is-past' : '',
                          win.hasLiveForecast ? 'has-live' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                      >
                        <div className="ktc-window-head">
                          <span className="ktc-window-dates">
                            {formatShortRange(win.startDateKey, win.endDateKey)}
                          </span>
                          <span className={`ktc-pill ${pillCls}`}>{pillText}</span>
                        </div>

                        <div className="ktc-window-sub">
                          <span>
                            Lunar trigger: <strong>{win.lunarAlignmentLabel}</strong>
                          </span>
                          <span>
                            Peak astro: <strong>{win.peakAstroFt.toFixed(2)} ft</strong>
                          </span>
                          {win.peakForecastFt !== null && (
                            <span>
                              Live FloodCast peak: <strong>{win.peakForecastFt.toFixed(2)} ft</strong>
                            </span>
                          )}
                        </div>

                        <div className="ktc-hero-actions">
                          <button
                            type="button"
                            className="ktc-btn-secondary"
                            onClick={() => jumpToDateKey(win.peakAstroDateKey)}
                          >
                            View in {MONTH_NAMES[Number(win.peakAstroDateKey.slice(5, 7)) - 1]} →
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          )}

          <p className="ktc-status-note">
            Astronomical high/low predictions from NOAA CO-OPS station {location.noaaStationId}
            {location.id === 'carolina-beach' ? ' (+60m Carolina Beach basin phase)' : ''}; lunar phases and perigees
            computed via Meeus ephemeris. Live storm-surge impact overlays automatically inside the 21-day FloodCast
            horizon.
          </p>
        </main>
      </IonContent>
    </IonPage>
  );
};
