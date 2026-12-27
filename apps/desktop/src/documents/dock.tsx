import { Drawer } from '@astryxdesign/core/Drawer';
import { LayoutPanel } from '@astryxdesign/core/Layout';
import { ResizeHandle, useResizable } from '@astryxdesign/core/Resizable';
import { VStack } from '@astryxdesign/core/Stack';
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { endPanel } from '../shell/entrance';
import { useUntilExited } from '../shell/exit';
import { useText } from './text';

/** Below this width the assistant floats over the page instead of making room beside it. */
export const narrowAt = 860;

/** The assistant opens and closes with this shortcut ("mod" is ⌘ on a Mac and Ctrl elsewhere). */
export const assistantKeys = 'mod+j';

/**
 * A dialog, a confirmation or the command palette is open somewhere. The assistant shortcut stays quiet under them.
 * The assistant itself is not one of them, so ⌘J can always close it.
 */
export function overlayOpen() {
  return Array.from(document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"]'))
    .some((element) => !element.hasAttribute('data-assistant') && !element.querySelector('[data-assistant]'));
}

/**
 * The state of an assistant panel beside a screen: open or closed, whether the window is too narrow to make room for it,
 * and whether its content is still mounted while it leaves.
 *
 * It opens from a button or ⌘J and closes from its own X or ⌘J. Focus goes to the message box on the way in and back to
 * the button that opened it (the one that carries `opener`) on the way out. The screen registers ⌘J itself, because only
 * it knows when the shortcut must stay quiet.
 */
export function useAssistantDock() {
  const t = useText();
  /** The screen's root: its width decides when the panel floats instead of docking. */
  const screen = useRef<HTMLDivElement>(null);
  /** Whichever button opens the assistant right now: focus returns to it when the panel closes. */
  const opener = useRef<HTMLButtonElement>(null);
  const pane = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const narrow = useNarrow(screen, narrowAt);
  const docked = useUntilExited(open, 280);
  const toggle = useCallback((next: boolean) => {
    setOpen(next);
    requestAnimationFrame(() => (next ? focusComposer(pane) : opener.current?.focus()));
  }, []);
  // Docked, the panel's width is the person's to drag, and it is remembered on this device. It is not collapsible: a
  // collapsible panel opens by sliding in from the window's edge, and beside a rail that slides shut at the same time
  // the two slides compounded into the panel sweeping in over the page (2026-12-26). The panel takes its place at once and only its content slides in.
  const size = useResizable({
    defaultSize: 400,
    minSize: 340,
    maxSize: 560,
    autoSaveId: 'kai.assistant',
  });
  return { label: t('assistant'), resizeLabel: t('doc.assistant.resize'), screen, opener, pane, open, toggle, narrow, docked, size };
}

export type AssistantDock = ReturnType<typeof useAssistantDock>;

/**
 * The panel docked at the end of the screen (the `end` slot of its Layout), with a handle to drag its width. It is there
 * only while open: it takes its place at once, and its content slides in and out.
 */
export function AssistantPanel({ dock, children }: { dock: AssistantDock; children: ReactNode }) {
  if (!dock.open) return null;
  return (
    <>
      <ResizeHandle direction="horizontal" isReversed hasDivider resizable={dock.size.props} label={dock.resizeLabel} />
      <LayoutPanel resizable={dock.size.props} padding={0} isScrollable={false} role="complementary" label={dock.label} data-assistant>
        <AssistantContent dock={dock} entering>{children}</AssistantContent>
      </LayoutPanel>
    </>
  );
}

/** In a window too narrow to make room, the assistant is a sheet over the end of the page. The page behind stays usable. */
export function AssistantDrawer({ dock, children }: { dock: AssistantDock; children: ReactNode }) {
  return (
    <Drawer isOpen={dock.open} onOpenChange={dock.toggle} label={dock.label} width={400} hasScrim={false} padding={0} data-assistant>
      {dock.docked && <AssistantContent dock={dock}>{children}</AssistantContent>}
    </Drawer>
  );
}

function AssistantContent({ dock, entering = false, children }: { dock: AssistantDock; entering?: boolean; children: ReactNode }) {
  // The drawer has its own slide, so only the docked panel's content slides here.
  const { pane } = dock;
  const ref = useCallback((element: HTMLElement | null) => {
    pane.current = element;
    const leave = entering ? endPanel(element) : undefined;
    return () => { pane.current = null; leave?.(); };
  }, [pane, entering]);
  return <VStack ref={ref} height="100%" data-assistant>{children}</VStack>;
}

/** The assistant's message box: a plain field, or the chat composer's editable element. */
const messageBox = 'textarea, [role="textbox"], [contenteditable="true"]';

/**
 * Puts the cursor in the assistant's message box once the chat has mounted it, without scrolling the panel while it
 * opens. The chat loads a moment after the panel, so this keeps looking for up to three seconds.
 */
function focusComposer(pane: RefObject<HTMLElement | null>, until = performance.now() + 3000) {
  const field = pane.current?.querySelector<HTMLElement>(messageBox);
  if (field) field.focus({ preventScroll: true });
  else if (performance.now() < until) requestAnimationFrame(() => focusComposer(pane, until));
}

/** True while the element is narrower than `limit` pixels. */
function useNarrow(ref: RefObject<HTMLElement | null>, limit: number) {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => setNarrow(element.getBoundingClientRect().width < limit);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, limit]);
  return narrow;
}
