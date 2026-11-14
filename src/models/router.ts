import type { ModelConfig } from '../domain/definitions.js';
import type { ModelAdapter, ModelRequest } from '../domain/model.js';
import { ModelRequestError } from './shared.js';

export interface ModelRouterOptions {
  profiles: Record<string, ModelConfig>;
  textModelId: string;
  visionModelId: string;
  loadModel(id: string, config: ModelConfig): Promise<ModelAdapter>;
}

export function createModelRouter(options: ModelRouterOptions): ModelAdapter {
  const textProfile = options.profiles[options.textModelId];
  const visionProfile = options.profiles[options.visionModelId];
  if (!textProfile) throw new ModelRequestError(`Unknown text model profile: ${options.textModelId}`);
  if (!visionProfile) throw new ModelRequestError(`Unknown vision model profile: ${options.visionModelId}`);

  const adapters = new Map<string, Promise<ModelAdapter>>();
  const load = (id: string, config: ModelConfig) => {
    let adapter = adapters.get(id);
    if (!adapter) {
      adapter = options.loadModel(id, config);
      adapters.set(id, adapter);
    }
    return adapter;
  };

  return {
    capabilities: { vision: visionProfile.vision, tools: textProfile.tools },
    async complete(request: ModelRequest) {
      const hasImages = request.messages.some(message => Boolean(message.images?.length));
      const id = hasImages ? options.visionModelId : options.textModelId;
      const config = hasImages ? visionProfile : textProfile;

      if (hasImages && config.vision !== true) {
        throw new ModelRequestError(`Model profile ${id} does not support vision requests`);
      }
      if (request.tools.length > 0 && config.tools !== true) {
        throw new ModelRequestError(`Model profile ${id} does not support tool requests`);
      }

      const model = await load(id, config);
      return model.complete(request);
    },
  };
}
