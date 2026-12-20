import type { Config } from '@netlify/functions';
import { handleTopicalMapApi } from '../../server/router';

export default (req: Request) => handleTopicalMapApi(req, process.env);

export const config: Config = {
  path: '/api/topical-map/*',
  method: ['GET', 'POST'],
};
