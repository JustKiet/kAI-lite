import { Link } from '@astryxdesign/core/Link';
import { Markdown as AstryxMarkdown, type MarkdownComponents, type MarkdownSource } from '@astryxdesign/core/Markdown';
import { memo, useEffect, useMemo, useRef, type MouseEvent } from 'react';
import { useIntl } from 'react-intl';
import { toast } from '../shell/toast';
import { externalUrl, openExternal } from './links';

/** The most numbered markers one reply can carry. Past this the text is left as it is. */
const maxMarkers = 99;

/**
 * The reply text, on Astryx's Markdown. Assistant text is untrusted, so three things are narrowed on top of it:
 * - links open outside the app through `openExternal`, and only http(s) links without credentials are links at all
 *   (anything else, such as `mailto:` or `javascript:`, is plain text);
 * - images are not drawn, so a reply cannot make the app fetch a remote address;
 * - raw HTML is never rendered (Astryx parses Markdown only and shows HTML as text).
 *
 * `[2]` in the text becomes a numbered marker when that many sources exist. The number is the source's position in the
 * list, so it matches the card and the side panel, not the order in which the markers happen to appear.
 */
export const Markdown = memo(function Markdown({ text, sourceCount = 0, cite, streaming = false, compact = false, headingLevelStart }: {
  text: string;
  /** How many sources the reply has: `[n]` for n up to this becomes a marker. */
  sourceCount?: number;
  /** Called with the zero-based source index when a numbered marker is pressed. */
  cite?: (index: number) => void;
  /** Text is still arriving: new text fades in. */
  streaming?: boolean;
  /** Tighter spacing, for a Markdown file shown in the side panel. */
  compact?: boolean;
  /** The level `#` renders at, for text shown under a page's own headings (a page has one h1). */
  headingLevelStart?: 1 | 2 | 3 | 4 | 5 | 6;
}) {
  const intl = useIntl();
  const citeRef = useRef(cite);
  useEffect(() => { citeRef.current = cite; }, [cite]);

  const sources = useMemo(() => {
    const count = Math.min(sourceCount, maxMarkers);
    if (count < 1) return undefined;
    // The title carries the marker's own number: Astryx numbers citations by first appearance, which would not match the list.
    return Object.fromEntries(Array.from({ length: count }, (_, index): [string, MarkdownSource] => [String(index + 1), { title: String(index + 1) }]));
  }, [sourceCount]);

  const components = useMemo<Partial<MarkdownComponents>>(() => ({
    image: () => null,
    link: ({ href, children }) => {
      const url = externalUrl(href);
      if (!url) return <>{children}</>;
      const open = (event: MouseEvent) => {
        event.preventDefault();
        void openExternal(url).catch(() => toast({ tone: 'danger', title: intl.formatMessage({ id: 'openFailed' }) }));
      };
      return (
        <Link href={url} type="inherit" isExternalLink newTabLabel={intl.formatMessage({ id: 'chat.link.external' })} onClick={open}>
          {children}
        </Link>
      );
    },
    citation: ({ source }) => {
      const n = Number(source.title) || 1;
      return (
        <sup>
          <Link type="inherit" label={intl.formatMessage({ id: 'chat.sourceNumber' }, { n })} onClick={() => citeRef.current?.(n - 1)}>
            {intl.formatNumber(n)}
          </Link>
        </sup>
      );
    },
  }), [intl]);

  return (
    <AstryxMarkdown density={compact ? 'compact' : 'default'} isStreaming={streaming} autolink="gfm" headingLevelStart={headingLevelStart}
      sources={sources} citationStyle="number" components={components}>
      {text}
    </AstryxMarkdown>
  );
});
