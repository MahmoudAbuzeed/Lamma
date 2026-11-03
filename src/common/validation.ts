import type { ValidationError } from 'class-validator';

/** One line per failed constraint, nested properties included. */
export function flattenValidationErrors(errors: ValidationError[]): string[] {
  const lines: string[] = [];
  const walk = (list: ValidationError[]) => {
    for (const e of list) {
      if (e.constraints) lines.push(...Object.values(e.constraints));
      if (e.children?.length) walk(e.children);
    }
  };
  walk(errors);
  return lines;
}
