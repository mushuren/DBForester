import type { Page } from 'playwright';
/** Establish an actual changed task configuration, without submitting a task. */
export async function pendingToolEdit(page:Page) {
 const about=page.getByRole('dialog',{name:/关于 DBForester/});
 if(await about.isVisible())await about.getByRole('button',{name:/^关\s*闭$/}).last().click();
 const toggle=page.getByRole('button',{name:'展开导航',exact:true});
 if(await toggle.isVisible())await toggle.click();
 await page.getByRole('menuitem',{name:'官方工具与任务',exact:false}).click();
 await page.locator('[data-workspace-page="tools"]:not([hidden])').waitFor();
 await page.getByRole('button',{name:'新建任务',exact:false}).click();
 const drawer=page.getByRole('dialog',{name:'新建任务',exact:true});
 const editor=drawer.getByRole('group',{name:'工具参数（JSON；原生命令行选项放在 native_options 对象中）',exact:true}).locator('textarea').first();
 await editor.focus();await page.keyboard.press('ControlOrMeta+A');await page.keyboard.insertText('{"gzip":true}');
 await drawer.getByRole('button',{name:/^关\s*闭$/}).last().click();await drawer.waitFor({state:'hidden'});
 await page.getByRole('button',{name:/^待处理 \d+ 项$/}).waitFor();
}
