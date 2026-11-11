import { createRedisClient } from '@kuva/redis';
import { config } from './env';

/** Shared Dragonfly connection for ephemeral state. */
export const redis = createRedisClient(config.redisUrl);
