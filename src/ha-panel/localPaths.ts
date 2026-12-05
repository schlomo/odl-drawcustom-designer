/**
 * Home Assistant's `/local/<name>` is an HTTP alias for `<config>/www/<name>`;
 * the stock renderer only opens absolute file paths. The panel expands it in
 * what it sends to `opendisplay.drawcustom` (and in the copyable action YAML)
 * with the `www_dir` the companion reports. Twin of
 * `custom_components/odl_designer/local_paths.py`; both are held to
 * `tests/fixtures/ha/local-references.json`.
 */
const LOCAL_PREFIX = '/local/'

export function expandLocalReference(reference: string, wwwDir: string): string {
  if (!reference.startsWith(LOCAL_PREFIX)) return reference
  let name: string
  try {
    const path = reference.split(/[?#]/, 1)[0]
    name = decodeURIComponent(path.slice(LOCAL_PREFIX.length))
  } catch {
    return reference
  }
  if (!name || name.includes('\0') || name.split('/').includes('..')) return reference
  return `${wwwDir.replace(/\/+$/, '')}/${name}`
}

/** Expand the `url` of every `dlimg` element — the only element that loads an image. */
export function expandPayloadImages(elements: unknown[], wwwDir: string): unknown[] {
  return elements.map((element) => {
    if (!element || typeof element !== 'object' || Array.isArray(element)) return element
    const record = element as Record<string, unknown>
    if (record.type !== 'dlimg' || typeof record.url !== 'string') return element
    return { ...record, url: expandLocalReference(record.url, wwwDir) }
  })
}
