import { Button } from '@astryxdesign/core/Button';
import { VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { useToast, type ToastOptions as AstryxToastOptions } from '@astryxdesign/core/Toast';
import { useEffect } from 'react';

/**
 * The app-wide `toast()`. Call it from anywhere, including code that is not a component (query callbacks, handlers).
 * It shows an Astryx toast through the viewport of the app frame: <ToastBridge /> (mounted once inside the AppShell)
 * hands the frame's `useToast()` function to this module. A toast fired before the frame has mounted waits for it.
 *
 * Astryx toasts have two types, `info` and `error`. `danger` is the error type: it stays until it is dismissed.
 * `success`, `info` and `warning` are all the info type, and every one of them hides itself after six seconds.
 */
export type ToastTone = 'success' | 'info' | 'warning' | 'danger';

export interface ToastOptions {
  tone: ToastTone;
  title: string;
  description?: string;
  /** One follow-up action, such as Undo. Pressing it runs `onPress` and dismisses the toast. */
  action?: { label: string; onPress: () => void };
}

type Show = ReturnType<typeof useToast>;

let show: Show | undefined;
const waiting: ToastOptions[] = [];

function present(showToast: Show, { tone, title, description, action }: ToastOptions) {
  const isError = tone === 'danger';
  const options: AstryxToastOptions = {
    type: isError ? 'error' : 'info',
    isAutoHide: !isError,
    autoHideDuration: 6000,
    body: description ? (
      <VStack gap={1}>
        <Text weight="semibold">{title}</Text>
        <Text color="secondary" size="sm">{description}</Text>
      </VStack>
    ) : title,
  };
  if (action) {
    options.endContent = <Button label={action.label} size="sm" onClick={() => { action.onPress(); dismiss(); }} />;
  }
  const dismiss = showToast(options);
}

export function toast(options: ToastOptions) {
  if (show) present(show, options);
  else waiting.push(options);
}

/** Mount once inside the AppShell: toasts need the shell's layer to stack above the page. */
export function ToastBridge() {
  const showToast = useToast();
  useEffect(() => {
    show = showToast;
    for (const options of waiting.splice(0)) present(showToast, options);
    return () => { if (show === showToast) show = undefined; };
  }, [showToast]);
  return null;
}
