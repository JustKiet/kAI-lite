/**
 * Pure rules for Settings: what Identity accepts, how a consent grant is built, and the country and time
 * zone lists. Nothing here touches React or the network, so it is unit tested.
 */
import { displayZone } from '../calendar/format';
import type { ConsentCategories, ConsentGrant, DataSource, Preferences } from '../platform/identity';

/** The place a person types. Empty strings are "not set". */
export interface Place { country: string; region: string; city: string }
export const emptyPlace: Place = { country: '', region: '', city: '' };

export interface Categories { timezone: boolean; location: boolean }

/** Identity's rule for a region or city: letters, digits, spaces and . , ' - ( ) / _, at most 100 characters. */
const PLACE_PATTERN = /^[\p{L}\p{N}_ .,'/()-]{1,100}$/u;

export const toNull = (value: string | null | undefined) => (value?.trim() ? value.trim() : null);

/** True when a typed region or city would be refused. Empty is allowed. */
export const placeInvalid = (value: string) => value.trim() !== '' && !PLACE_PATTERN.test(value.trim());

export const placeValid = (place: Place) => !placeInvalid(place.region) && !placeInvalid(place.city);

export const placeOf = (prefs: Pick<Preferences, 'country' | 'region' | 'city'>): Place => ({
  country: prefs.country ?? '', region: prefs.region ?? '', city: prefs.city ?? '',
});

export const samePlace = (a: Place, b: Place) =>
  toNull(a.country) === toNull(b.country) && toNull(a.region) === toNull(b.region) && toNull(a.city) === toNull(b.city);

/** The categories a person has granted, always both keys. */
export const granted = (categories: ConsentCategories | null | undefined): Categories => ({
  timezone: Boolean(categories?.timezone), location: Boolean(categories?.location),
});

/** No choice is recorded, or it was made under an older version of the terms. */
export function needsConsent(prefs: Pick<Preferences, 'consent_version' | 'current_consent_version'>) {
  return !prefs.consent_version || prefs.consent_version !== prefs.current_consent_version;
}

/** A choice was recorded under an older version: the dialog says the terms were updated. */
export const consentOutdated = (prefs: Pick<Preferences, 'consent_version' | 'current_consent_version'>) =>
  Boolean(prefs.consent_version) && prefs.consent_version !== prefs.current_consent_version;

/**
 * A consent grant always carries the service's current version. It replaces what is stored, so the values
 * that should stay are sent again and anything left out is cleared. Values of a category that is off are
 * sent as null: the service drops them anyway.
 */
export function consentGrant(
  version: string,
  categories: Categories,
  values: { timezone: string | null; place: Place },
  source: DataSource,
): ConsentGrant {
  return {
    version,
    data_source: source,
    categories,
    timezone: categories.timezone ? toNull(values.timezone) : null,
    country: categories.location ? toNull(values.place.country) : null,
    region: categories.location ? toNull(values.place.region) : null,
    city: categories.location ? toNull(values.place.city) : null,
  };
}

/** Where a place came from: typed by the person, or read from the device's time zone. */
export const sourceFor = (categories: Categories): DataSource => (categories.location ? 'manual' : 'browser');

/* ---------- time zones ---------- */

/** The device's time zone by the name people know it by: Chromium reports Asia/Saigon, the zone is Asia/Ho_Chi_Minh. */
export const deviceTimeZone = () => displayZone(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');

export function validZone(zone: string | null | undefined): zone is string {
  if (!zone) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * Every zone this runtime knows, plus `current`, by the name people look for and sorted. Chromium lists a few
 * zones under an older name (Asia/Saigon, Asia/Calcutta, Europe/Kiev); `displayZone` gives the current one, and
 * Identity accepts both.
 */
export function zoneNames(current?: string | null): string[] {
  const known = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  const names = [...known, ...(current ? [current] : []), 'UTC'].map(displayZone);
  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}

/** "GMT+7" for a zone at an instant. */
export function offsetLabel(zone: string, locale: string, at = Date.now()) {
  try {
    const part = new Intl.DateTimeFormat(locale, { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(at)
      .find((item) => item.type === 'timeZoneName');
    return part?.value ?? zone;
  } catch {
    return zone;
  }
}

/** "GMT+7" from the offset Identity reports, which is in minutes east of UTC. */
export function offsetFromMinutes(minutes: number) {
  const sign = minutes < 0 ? '−' : '+';
  const total = Math.abs(minutes);
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  return `GMT${sign}${hours}${rest ? `:${String(rest).padStart(2, '0')}` : ''}`;
}

/** The names people search for: "Asia/Ho Chi Minh". */
export const zoneLabel = (zone: string) => zone.replace(/_/g, ' ');

/* ---------- countries ---------- */

// ISO 3166-1 alpha-2, officially assigned codes. Names come from the browser's own Intl data.
const COUNTRY_CODES = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ '
  + 'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR '
  + 'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP '
  + 'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT '
  + 'MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW '
  + 'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG '
  + 'UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
).split(' ');

const countryCache = new Map<string, { code: string; name: string }[]>();

/** Every country named and sorted in `locale`. */
export function countries(locale: string): { code: string; name: string }[] {
  let list = countryCache.get(locale);
  if (!list) {
    let names: Intl.DisplayNames | undefined;
    try {
      names = new Intl.DisplayNames([locale], { type: 'region' });
    } catch {
      names = undefined;
    }
    const collator = new Intl.Collator(locale);
    list = COUNTRY_CODES.map((code) => ({ code, name: names?.of(code) ?? code })).sort((a, b) => collator.compare(a.name, b.name));
    countryCache.set(locale, list);
  }
  return list;
}

export function countryName(code: string | null | undefined, locale: string) {
  if (!code) return '';
  return countries(locale).find((country) => country.code === code)?.name ?? code;
}

/* ---------- display settings ---------- */

/** ISO weekdays offered as the first day of the week: the three conventions in use. */
export const WEEK_STARTS = [1, 6, 7] as const;

/** The long name of an ISO weekday (1 is Monday) in `locale`. 1 January 2024 was a Monday. */
export function weekdayName(locale: string, isoDay: number) {
  return new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(Date.UTC(2024, 0, isoDay));
}

/** The app's two languages. A language setting such as `vi-VN` selects Vietnamese. */
export const LANGUAGES = [{ code: 'en', name: 'English' }, { code: 'vi', name: 'Tiếng Việt' }] as const;

export function languageOf(locale: string | null | undefined): 'en' | 'vi' {
  return (locale ?? '').toLowerCase().startsWith('vi') ? 'vi' : 'en';
}
