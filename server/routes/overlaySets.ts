import dataSource from '@server/datasource';
import { SetRequestError } from '@server/lib/overlays/overlaySets/errors';
import {
  buildExport,
  buildPrefill,
} from '@server/lib/overlays/overlaySets/export';
import { SetFormatError } from '@server/lib/overlays/overlaySets/format';
import { listSets } from '@server/lib/overlays/overlaySets/list';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import type { Response } from 'express';
import { Router } from 'express';

const router = Router();

export function sendSetError(res: Response, error: unknown): boolean {
  if (error instanceof SetRequestError) {
    res
      .status(error.status)
      .json(
        error.code
          ? { code: error.code, error: error.message }
          : { error: error.message }
      );
    return true;
  }
  if (error instanceof SetFormatError) {
    res.status(400).json({ code: error.code, error: error.message });
    return true;
  }
  return false;
}

const collectionName = (ref: string) =>
  getSettings().plex.collectionConfigs?.find((c) => c.id === ref)?.name;

router.get('/', async (_req, res, next) => {
  try {
    return res.status(200).json({ sets: await listSets(dataSource) });
  } catch (error) {
    logger.error('Failed to list overlay sets:', error);
    return next({ status: 500, message: 'Failed to list overlay sets' });
  }
});

router.get('/export/prefill', async (req, res, next) => {
  try {
    const raw =
      typeof req.query.templateIds === 'string' ? req.query.templateIds : '';
    const ids = raw
      .split(',')
      .filter(Boolean)
      .map((v) => Number(v));
    if (ids.length === 0 || ids.some((id) => !Number.isSafeInteger(id))) {
      return res.status(400).json({ error: 'templateIds is required' });
    }
    const setUuid =
      typeof req.query.setUuid === 'string' ? req.query.setUuid : undefined;
    return res.status(200).json(await buildPrefill(dataSource, ids, setUuid));
  } catch (error) {
    if (sendSetError(res, error)) return;
    logger.error('Failed to build export prefill:', error);
    return next({ status: 500, message: 'Failed to build export prefill' });
  }
});

router.post('/export', async (req, res, next) => {
  try {
    const result = await buildExport(dataSource, req.body, { collectionName });
    res.set({
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${result.filename}"`,
      'Content-Length': String(result.zip.length),
    });
    res.on('finish', () => {
      result.commit().catch((error) => {
        logger.error('Failed to record overlay set export:', error);
      });
    });
    return res.status(200).end(result.zip);
  } catch (error) {
    if (sendSetError(res, error)) return;
    logger.error('Failed to export overlay set:', error);
    return next({ status: 500, message: 'Failed to export overlay set' });
  }
});

export default router;
