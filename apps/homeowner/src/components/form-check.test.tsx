import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { EMAIL_WORDS, FieldProblem, PASSWORD_WORDS, problemOf, problemProps } from './form-check';

/** FIX-HO-020 (plan G-HO-020-5). What happens in a browser is `ho-020-a11y-baseline.spec.ts`, A7 and A8. */
describe('the message of a field that cannot be sent', () => {
  it('says what is missing, what is wrong with an address, and nothing about a good value', () => {
    const good = { valueMissing: false, typeMismatch: false };
    expect(problemOf(good, EMAIL_WORDS)).toBeUndefined();
    expect(problemOf({ ...good, valueMissing: true }, EMAIL_WORDS)).toBe(EMAIL_WORDS.missing);
    expect(problemOf({ ...good, typeMismatch: true }, EMAIL_WORDS)).toBe(EMAIL_WORDS.mismatch);
    expect(problemOf({ ...good, valueMissing: true }, PASSWORD_WORDS)).toBe('Enter a password.');
  });

  it('belongs to its field by id, beside anything else that describes the field', () => {
    const problems = { email: 'Enter your email address.' };
    expect(problemProps(problems, 'email')).toEqual({
      'aria-invalid': true,
      'aria-describedby': 'email-problem',
    });
    expect(problemProps(problems, 'email', 'email-help')).toEqual({
      'aria-invalid': true,
      'aria-describedby': 'email-problem email-help',
    });
    expect(problemProps(problems, 'code', 'code-help')).toEqual({
      'aria-describedby': 'code-help',
    });
    expect(problemProps(problems, 'code')).toEqual({});
    const markup = renderToStaticMarkup(<FieldProblem id="email" problems={problems} />);
    expect(markup).toContain('id="email-problem"');
    expect(markup).toContain('role="alert"');
    expect(renderToStaticMarkup(<FieldProblem id="code" problems={problems} />)).toBe('');
  });
});
