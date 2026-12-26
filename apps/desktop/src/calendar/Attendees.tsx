import { Icon } from '@astryxdesign/core/Icon';
import { VStack, HStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Token } from '@astryxdesign/core/Token';
import { UserPlus } from 'lucide-react';
import { useState, type KeyboardEvent } from 'react';
import { useText } from './text';

/** One attendee row: `id` is set once the service has it. */
export interface Person { key: string; id?: string; email: string; name: string | null }

export const personLabel = (person: Person) => person.name?.trim() || person.email;
const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

/** The attendees as removable tokens under an "Add people…" box; Enter, a comma or leaving the box adds what is typed. */
export function Attendees({ people, onAdd, onRemove, disabled }: {
  people: Person[];
  onAdd: (email: string) => void;
  onRemove: (person: Person) => void;
  disabled?: boolean;
}) {
  const t = useText();
  const [text, setText] = useState('');
  const [invalid, setInvalid] = useState(false);

  function commit() {
    const email = text.trim().replace(/[,;]$/, '');
    if (!email) return true;
    if (!EMAIL.test(email)) {
      setInvalid(true);
      return false;
    }
    onAdd(email);
    setText('');
    setInvalid(false);
    return true;
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter' || event.key === ',' || event.key === ';') {
      // Enter in a form would submit the dialog; here it adds the person.
      event.preventDefault();
      commit();
    } else if (event.key === 'Backspace' && !text && people.length) {
      onRemove(people[people.length - 1]);
    }
  }

  return (
    <VStack gap={2} role="group" aria-labelledby="event-attendees">
      <Text as="div" type="label" id="event-attendees">{t('ev.attendees')}</Text>
      <TextInput
        label={t('ev.addPeopleLabel')}
        isLabelHidden
        placeholder={t('ev.addPeople')}
        startIcon={<Icon icon={UserPlus} />}
        inputMode="email"
        autoComplete="off"
        isDisabled={disabled}
        status={invalid ? { type: 'error', message: t('ev.attendeeInvalid') } : undefined}
        value={text}
        onChange={(value) => { setText(value); setInvalid(false); }}
        onKeyDown={onKeyDown}
        onBlur={() => { if (text.trim()) commit(); }}
      />
      {people.length > 0 && (
        <HStack gap={1} wrap="wrap">
          {people.map((person) => (
            <Token
              key={person.key}
              label={personLabel(person)}
              description={person.name?.trim() ? person.email : undefined}
              isDisabled={disabled}
              onRemove={disabled ? undefined : () => onRemove(person)}
            />
          ))}
        </HStack>
      )}
    </VStack>
  );
}
