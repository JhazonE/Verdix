type LandingSection = {
  /** Omit when the items were already filtered by permission. */
  permission?: string;
  items: { href: string }[];
};

/**
 * First page the user may open, in sidebar order. Used to move someone off a
 * page they are not allowed to see (login and "/" both send everyone to
 * /dashboard, whatever their permissions).
 */
export function firstAccessibleHref(
  sections: LandingSection[],
  hasPermission: (permission?: string) => boolean,
): string | null {
  for (const section of sections) {
    if (section.permission && !hasPermission(section.permission)) continue;
    if (section.items.length > 0) return section.items[0].href;
  }
  return null;
}
