/**
 * Name shown to the customer: never the full name or phone. Person -> first name + first letter of the next word;
 * company -> first 6 characters; a name without letters (a phone number) -> first 3 digits.
 */
export function maskMemberName(name: string, isCompany: boolean): string {
  const clean = name.trim().replace(/\s+/g, ' ');
  if (!clean) return '***';
  if (!/\p{L}/u.test(clean)) return `${Array.from(clean.replace(/\D/g, '')).slice(0, 3).join('')}***`;
  if (isCompany) return `${Array.from(clean).slice(0, 6).join('')}***`;
  const [first, second] = clean.split(' ');
  return second ? `${first} ${Array.from(second)[0]}***` : first;
}
