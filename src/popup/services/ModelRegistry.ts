import type { Engine } from '../components/EngineDropdown';
import modelsRegistryData from '../../shared/models-registry.json';
import { TRANSLATION_ENGINE_CAPABILITIES } from '../../shared/translationEngines';

export class ModelRegistry {
  /**
   * Returns the WebLLM models supported by the bundled static registry.
   *
   * @returns The local WebLLM models available for selection.
   */
  private static async fetchModels(): Promise<Engine[]> {
    return modelsRegistryData
      .filter((model) => model.engine === 'webllm')
      .map((model) => ({
        id: model.id,
        name: model.name,
        type: 'local',
        isDownloaded: false,
        hardware: 'WebGPU',
        vramEstimate: model.vramEstimate,
      }));
  }

  /**
   * Returns the translation engines that the popup may present to the user.
   *
   * API engine ids and labels come from the shared capability catalog so a new engine kind cannot
   * drift between the popup list and the background validator.
   *
   * @returns Hosted API engines followed by supported local WebLLM models.
   */
  public static async getAvailableEngines(): Promise<Engine[]> {
    const staticModels = await this.fetchModels();
    const apiEngines: Engine[] = TRANSLATION_ENGINE_CAPABILITIES
      .filter((capability) => capability.id === 'gg-translate' || capability.id === 'cloudflare-translate')
      .map((capability) => ({
        id: capability.id,
        name: capability.label,
        type: 'api',
        isDownloaded: true,
      }));

    return [...apiEngines, ...staticModels];
  }
}
