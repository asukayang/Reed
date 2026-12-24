import { CoreArgs } from './Core';
import { picker, fileIo as fs, fileUri } from '@kit.CoreFileKit';
import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { Book, call } from './Core';

interface ImportIssue { path: string; message: string }
interface Report { imported: Book[]; errors: ImportIssue[] }
export async function chooseBooks(context: common.UIAbilityContext, folder: boolean): Promise<string> {
  const options = new picker.DocumentSelectOptions();
  options.selectMode = folder ? picker.DocumentSelectMode.FOLDER : picker.DocumentSelectMode.FILE;
  options.maxSelectNumber = folder ? 1 : 100;
  if (!folder) options.fileSuffixFilters = ['书籍与漫画|.epub,.txt,.pdf,.cbz,.zip'];
  const uris = await new picker.DocumentViewPicker(context).select(options);
  if (!uris.length) return '';
  const paths: string[] = [];
  const errors: string[] = [];
  for (const uri of uris) {
    // The picker grant expires; never record it as a permanent book location.
    const dir = context.filesDir + '/imports/' + util.generateRandomUUID();
    try {
      await fs.mkdir(dir, true);
      const name = new fileUri.FileUri(uri).name;
      if (!name || name === '.' || name === '..' || name.includes('/')) throw new Error('文件名不可用');
      if (folder) {
        await fs.copy(uri, fileUri.getUriFromPath(dir));
        paths.push(await fs.access(dir + '/' + name) ? dir + '/' + name : dir);
      } else {
        const source = await fs.open(uri, fs.OpenMode.READ_ONLY);
        try { await fs.copyFile(source.fd, dir + '/' + name); } finally { await fs.close(source); }
        paths.push(dir + '/' + name);
      }
    } catch (e) { errors.push(String(e)); }
  }
  const result = await call<Report>('import_paths', { paths: paths } as CoreArgs);
  result.errors.forEach((err: ImportIssue) => errors.push(err.message));
  return `已导入 ${result.imported.length} 本` + (errors.length ? `，${errors.length} 项失败：${errors[0]}` : '');
}
