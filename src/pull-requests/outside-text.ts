/** Text from a pull request, or from a run, made fit to be kept in the log and shown to anyone. */

import { maskSecretValues } from '../library/secret-values.js';
import { oneLine, plainText } from '../triage/quoted-evidence.js';

/** `text` with a note in the place of any credential. What hides in it comes out first, or it could hide a credential too. */
export const withoutSecrets = (text: string): string => maskSecretValues(plainText(text));

/** {@link withoutSecrets}, on one line of at most `maxChars`. */
export const remark = (text: string, maxChars: number): string => oneLine(withoutSecrets(text), maxChars);
