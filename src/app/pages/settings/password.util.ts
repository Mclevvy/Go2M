export interface PasswordCheck {
  ok: boolean;
  problems: string[];
}

/**
 * Firebase only enforces 6 characters, but that is the floor, not a good
 * password. These rules are what the security screen actually explains.
 */
export function checkPassword(pw: string): PasswordCheck {
  const problems: string[] = [];
  if (pw.length < 8) problems.push('At least 8 characters');
  if (!/[a-z]/.test(pw)) problems.push('One lowercase letter');
  if (!/[A-Z]/.test(pw)) problems.push('One uppercase letter');
  if (!/\d/.test(pw)) problems.push('One number');
  if (/^(.)\1+$/.test(pw)) problems.push('Not just one repeated character');
  return { ok: problems.length === 0, problems };
}

export function samePassword(a: string, b: string) {
  return a.length > 0 && a === b;
}
