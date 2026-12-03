/**
 * Errors that cross into the sandbox keep only a short type name and a message
 * (BR-08). Odoo's traceback (`error.data.debug`) never leaves the client.
 */
export class CodeModeError extends Error {
  constructor(name: string, message: string) {
    super(message);
    this.name = name;
  }
}

/** A method outside the read-only list (BR-05). */
export const readOnlyError = (model: string, method: string) =>
  new CodeModeError(
    'ReadOnlyError',
    `${model}.${method} is blocked: this server is read-only. Allowed: search, search_read, search_count, read, read_group, fields_get, name_search, default_get.`,
  );

/** A model or field on the hidden list (BR-10). */
export const hiddenError = (what: string) =>
  new CodeModeError('HiddenError', `${what} is hidden by the administrator and cannot be read.`);

/** A per-run limit was exceeded; the run stops (BR-02, BR-06). */
export class LimitError extends CodeModeError {
  constructor(message: string) {
    super('LimitError', message);
  }
}
