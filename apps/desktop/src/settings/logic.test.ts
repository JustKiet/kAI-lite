import { describe, expect, it } from 'vitest';
import {
  consentGrant, consentOutdated, countries, countryName, deviceTimeZone, emptyPlace, granted, languageOf, needsConsent,
  offsetFromMinutes, offsetLabel, placeInvalid, placeOf, placeValid, samePlace, sourceFor, toNull, validZone, weekdayName,
  zoneLabel, zoneNames,
} from './logic';

describe('typed places', () => {
  it('accepts what Identity accepts and refuses the rest', () => {
    for (const value of ['', '  ', 'Hà Nội', "Cote d'Ivoire", 'St. John’s'.replace('’', "'"), 'Ho Chi Minh City', 'Bà Rịa - Vũng Tàu', 'Zone (north)/east, 2']) {
      expect(placeInvalid(value), value).toBe(false);
    }
    for (const value of ['<script>', 'a;b', 'city\nname', 'x'.repeat(101), 'emoji 🙂']) {
      expect(placeInvalid(value), value).toBe(true);
    }
  });

  it('judges a whole place and compares places ignoring empty strings and padding', () => {
    expect(placeValid({ country: 'VN', region: '', city: 'Hà Nội' })).toBe(true);
    expect(placeValid({ country: 'VN', region: '#', city: '' })).toBe(false);
    expect(samePlace({ country: 'VN', region: ' ', city: 'Hà Nội ' }, { country: 'VN', region: '', city: 'Hà Nội' })).toBe(true);
    expect(samePlace(emptyPlace, { ...emptyPlace, city: 'Huế' })).toBe(false);
    expect(placeOf({ country: null, region: null, city: 'Huế' })).toEqual({ country: '', region: '', city: 'Huế' });
    expect(toNull('  ')).toBeNull();
    expect(toNull(' Huế ')).toBe('Huế');
  });
});

describe('consent', () => {
  const none = { consent_version: null, current_consent_version: 'v2' };
  const old = { consent_version: 'v1', current_consent_version: 'v2' };
  const current = { consent_version: 'v2', current_consent_version: 'v2' };

  it('asks when no choice is recorded or the terms changed since', () => {
    expect(needsConsent(none)).toBe(true);
    expect(needsConsent(old)).toBe(true);
    expect(needsConsent(current)).toBe(false);
  });

  it('calls a choice outdated only when one exists under another version', () => {
    expect(consentOutdated(none)).toBe(false);
    expect(consentOutdated(old)).toBe(true);
    expect(consentOutdated(current)).toBe(false);
  });

  it('reads categories with both keys, whatever the service sent', () => {
    expect(granted({})).toEqual({ timezone: false, location: false });
    expect(granted(null)).toEqual({ timezone: false, location: false });
    expect(granted({ timezone: true })).toEqual({ timezone: true, location: false });
  });

  it('builds a grant at the current version that sends only values of granted categories', () => {
    const place = { country: 'VN', region: '', city: ' Hà Nội ' };
    expect(consentGrant('v2', { timezone: true, location: true }, { timezone: 'Asia/Ho_Chi_Minh', place }, 'manual')).toEqual({
      version: 'v2', data_source: 'manual', categories: { timezone: true, location: true },
      timezone: 'Asia/Ho_Chi_Minh', country: 'VN', region: null, city: 'Hà Nội',
    });
    expect(consentGrant('v2', { timezone: true, location: false }, { timezone: 'Asia/Ho_Chi_Minh', place }, 'browser')).toEqual({
      version: 'v2', data_source: 'browser', categories: { timezone: true, location: false },
      timezone: 'Asia/Ho_Chi_Minh', country: null, region: null, city: null,
    });
    expect(consentGrant('v2', { timezone: false, location: false }, { timezone: 'Asia/Ho_Chi_Minh', place }, 'browser')).toEqual({
      version: 'v2', data_source: 'browser', categories: { timezone: false, location: false },
      timezone: null, country: null, region: null, city: null,
    });
  });

  it('marks a place as typed and a bare time zone as read from the device', () => {
    expect(sourceFor({ timezone: true, location: true })).toBe('manual');
    expect(sourceFor({ timezone: true, location: false })).toBe('browser');
  });
});

describe('time zones', () => {
  it('knows valid zones and refuses invented ones', () => {
    expect(validZone('Europe/Berlin')).toBe(true);
    expect(validZone('Mars/Olympus')).toBe(false);
    expect(validZone('')).toBe(false);
    expect(validZone(null)).toBe(false);
  });

  it('lists each zone once, by its current name, including the one in use and UTC', () => {
    const names = zoneNames('Asia/Saigon');
    expect(names).toContain('Asia/Ho_Chi_Minh');
    expect(names).not.toContain('Asia/Saigon');
    expect(names).toContain('UTC');
    expect(new Set(names).size).toBe(names.length);
    expect(zoneNames('Custom/Zone')).toContain('Custom/Zone');
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
  });

  it('names the device zone by its current name', () => {
    expect(validZone(deviceTimeZone())).toBe(true);
    expect(deviceTimeZone()).not.toBe('Asia/Saigon');
  });

  it('writes offsets and labels', () => {
    expect(offsetFromMinutes(420)).toBe('GMT+7');
    expect(offsetFromMinutes(330)).toBe('GMT+5:30');
    expect(offsetFromMinutes(-210)).toBe('GMT−3:30');
    expect(offsetFromMinutes(0)).toBe('GMT+0');
    expect(offsetLabel('Asia/Ho_Chi_Minh', 'en', Date.UTC(2026, 9, 9))).toBe('GMT+7');
    expect(offsetLabel('Nowhere/Land', 'en')).toBe('Nowhere/Land');
    expect(zoneLabel('America/Argentina/Buenos_Aires')).toBe('America/Argentina/Buenos Aires');
  });
});

describe('countries', () => {
  it('names every country in the language asked for and sorts them there', () => {
    expect(countryName('VN', 'en')).toBe('Vietnam');
    expect(countryName('VN', 'vi')).toBe('Việt Nam');
    expect(countryName('', 'en')).toBe('');
    expect(countryName('ZZ', 'en')).toBe('ZZ');
    const english = countries('en').map((country) => country.name);
    expect(english).toEqual([...english].sort(new Intl.Collator('en').compare));
    expect(countries('en').length).toBeGreaterThan(240);
    expect(new Set(countries('en').map((country) => country.code)).size).toBe(countries('en').length);
  });
});

describe('language and week', () => {
  it('maps any Vietnamese locale to Vietnamese and everything else to English', () => {
    expect(languageOf('vi')).toBe('vi');
    expect(languageOf('vi-VN')).toBe('vi');
    expect(languageOf('en-GB')).toBe('en');
    expect(languageOf('fr')).toBe('en');
    expect(languageOf(null)).toBe('en');
  });

  it('names the first day of the week in the viewer language', () => {
    expect(weekdayName('en', 1)).toBe('Monday');
    expect(weekdayName('en', 7)).toBe('Sunday');
    expect(weekdayName('vi', 6)).toBe('Thứ Bảy');
  });
});
