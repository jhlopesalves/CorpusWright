/** Whether two written forms are one type, by the rule of the core, `type_key`. */

/** NFC, one kind of apostrophe and, without case, lower case. */
export function typeKey(form: string, caseSensitive: boolean): string {
  const composed = form.normalize("NFC");
  return (caseSensitive ? composed : composed.toLowerCase().normalize("NFC"))
    .replace(/[\u2018\u2019\u02BC\uFF07]/g, "'");
}
