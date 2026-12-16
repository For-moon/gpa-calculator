/**
 * Converts a Vietnamese profile name into a safe ASCII lowercase URL/object-key slug.
 */
export function slugifyProfileName(name: string): string {
  const slug = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'ho-so';
}
