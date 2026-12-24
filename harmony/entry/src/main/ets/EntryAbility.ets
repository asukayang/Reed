import { UIAbility, Configuration } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { foreground } from 'libreed.so';

export default class EntryAbility extends UIAbility {
  onWindowStageCreate(stage: window.WindowStage): void {
    AppStorage.setOrCreate('systemDark', this.context.config.colorMode === 0);
    stage.loadContent('pages/Index');
  }
  onConfigurationUpdate(config: Configuration): void { AppStorage.setOrCreate('systemDark', config.colorMode === 0); }
  onForeground(): void { AppStorage.setOrCreate('active', true); if (AppStorage.get<boolean>('coreReady')) foreground(true); }
  onBackground(): void { AppStorage.setOrCreate('active', false); if (AppStorage.get<boolean>('coreReady')) foreground(false); }
}
