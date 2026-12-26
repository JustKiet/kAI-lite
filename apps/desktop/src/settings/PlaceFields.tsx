import { Grid } from '@astryxdesign/core/Grid';
import { Selector } from '@astryxdesign/core/Selector';
import { VStack } from '@astryxdesign/core/Stack';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useMemo } from 'react';
import { useIntl } from 'react-intl';
import { countries, placeInvalid, type Place } from './logic';
import { useText } from './text';

/** Country, region and city: what "an approximate location" is made of. Used by Time & location and by the consent dialog. */
export function PlaceFields({ place, onChange, onEnter, layout = 'grid' }: {
  place: Place;
  onChange: (place: Place) => void;
  /** Enter in the region or city field. */
  onEnter?: () => void;
  /** `grid` puts the three side by side while there is room; `stack` is for a narrow dialog. */
  layout?: 'grid' | 'stack';
}) {
  const t = useText();
  const { locale } = useIntl();
  const options = useMemo(() => countries(locale).map(({ code, name }) => ({ value: code, label: name })), [locale]);
  const fields = [
    <Selector key="country" label={t('st.country')} placeholder={t('st.country.choose')} emptySearchText={t('st.country.none')}
      hasSearch hasClear options={options} value={place.country || null}
      onChange={(country) => onChange({ ...place, country: country ?? '' })} />,
    <TextInput key="region" label={t('st.region')} placeholder={t('st.optional')} value={place.region} autoComplete="off" onEnter={onEnter}
      onChange={(region) => onChange({ ...place, region })}
      status={placeInvalid(place.region) ? { type: 'error', message: t('st.place.invalid', { field: t('st.region') }) } : undefined} />,
    <TextInput key="city" label={t('st.city')} placeholder={t('st.optional')} value={place.city} autoComplete="off" onEnter={onEnter}
      onChange={(city) => onChange({ ...place, city })}
      status={placeInvalid(place.city) ? { type: 'error', message: t('st.place.invalid', { field: t('st.city') }) } : undefined} />,
  ];
  return layout === 'grid'
    ? <Grid columns={{ minWidth: 200, max: 3 }} gap={4}>{fields}</Grid>
    : <VStack gap={4}>{fields}</VStack>;
}
