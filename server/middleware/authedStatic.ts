import { checkUser, isAuthenticated } from '@server/middleware/auth';
import type { RequestHandler } from 'express';
import express from 'express';

export const authedStatic = (
  sessionMiddleware: RequestHandler,
  dir: string,
  options: {
    maxAgeSeconds?: number;
    setHeaders?: (res: express.Response, filePath: string) => void;
  } = {}
): RequestHandler[] => {
  const maxAge = options.maxAgeSeconds ?? 0;
  return [
    sessionMiddleware,
    checkUser,
    isAuthenticated(),
    express.static(dir, {
      cacheControl: false,
      setHeaders: (res, filePath) => {
        options.setHeaders?.(res, filePath);
        res.setHeader('Cache-Control', `private, max-age=${maxAge}`);
      },
    }),
  ];
};
