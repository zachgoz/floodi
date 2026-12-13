import { useEffect, useMemo, useState } from 'react';
import { DEFAULT_LOCATION_ID, LOCATIONS } from 'src/constants/locations';
import { useChallengerOutlook } from 'src/components/dashboard/useChallengerOutlook';
import {
  buildAnnualCalendarModel,
  fetchAnnualNoaaHiLo,
  getStationPhaseShiftMinutes,
  type AnnualCalendarModel,
  type HiLoTideEvent,
} from 'src/utils/kingTideCalendar';

export interface UseAnnualTideCalendarResult {
  model: AnnualCalendarModel;
  loading: boolean;
  error: string | null;
  hasLiveForecast: boolean;
  forecastGeneratedAt: string | null;
  retry: () => void;
}

export function useAnnualTideCalendar(
  locationId: string,
  year: number,
  now?: Date
): UseAnnualTideCalendarResult {
  const location = LOCATIONS[locationId] ?? LOCATIONS[DEFAULT_LOCATION_ID];
  const phaseShift = getStationPhaseShiftMinutes(location.id);
  const { challenger } = useChallengerOutlook(location.id);

  const [hiLoEvents, setHiLoEvents] = useState<HiLoTideEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    fetchAnnualNoaaHiLo(location.noaaStationId, year, phaseShift, controller.signal)
      .then(events => {
        if (!active) return;
        setHiLoEvents(events);
        setLoading(false);
      })
      .catch(err => {
        if (!active || controller.signal.aborted) return;
        setHiLoEvents([]);
        setError(err instanceof Error ? err.message : 'Unable to load annual NOAA tide predictions');
        setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [location.noaaStationId, year, phaseShift, retryToken]);

  const model = useMemo(
    () =>
      buildAnnualCalendarModel({
        year,
        location,
        hiLoEvents,
        challenger,
        now,
      }),
    [year, location, hiLoEvents, challenger, now]
  );

  return {
    model,
    loading,
    error,
    hasLiveForecast: Boolean(challenger && challenger.locationId === location.id && challenger.points.length > 0),
    forecastGeneratedAt: challenger?.generatedAt ?? null,
    retry: () => setRetryToken(n => n + 1),
  };
}
