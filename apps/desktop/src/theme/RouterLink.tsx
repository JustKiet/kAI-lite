import type { ComponentPropsWithRef } from 'react';
import { Link } from 'react-router';

/**
 * The link Astryx components render (SideNavItem, Breadcrumbs, Link, Tab …) through <LinkProvider>. An app path such as
 * "/agents" goes through the router, so the HashRouter keeps the page and the navigation stays client-side; anything
 * else (https:, mailto:, #anchor) stays a plain anchor.
 */
export function RouterLink({ href, ...props }: ComponentPropsWithRef<'a'>) {
  if (href && href.startsWith('/') && !href.startsWith('//')) return <Link to={href} {...props} />;
  return <a href={href} {...props} />;
}
