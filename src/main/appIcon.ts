import { app } from 'electron';

const icons = new Map<string, string>();

/** The icon of a program as an image URL, or empty. */
export async function appIcon(path: string): Promise<string> {
  if (path === '') return '';
  let icon = icons.get(path);
  if (icon === undefined) {
    icon = await app.getFileIcon(path, { size: 'normal' }).then(
      (image) => (image.isEmpty() ? '' : image.resize({ width: 32, height: 32 }).toDataURL()),
      () => ''
    );
    icons.set(path, icon);
  }
  return icon;
}
