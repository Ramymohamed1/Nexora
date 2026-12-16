import path from "node:path";
import cors from "cors";
import express, { type Router } from "express";
import helmet from "helmet";
import { env } from "./config/env";
import { setupSwagger } from "./config/swagger";
import { devCheckoutRouter } from "./routes/devCheckout";
import { errorHandler } from "./middlewares/errorHandler";
import { httpLogger } from "./middlewares/httpLogger";
import { notFound } from "./middlewares/notFound";
import { requestContext } from "./middlewares/requestContext";
import { apiRouter } from "./routes";

export function createApp(router: Router = apiRouter) {
  const app = express();

  app.disable("x-powered-by");
  app.set("trust proxy", env.TRUST_PROXY);

  app.use(requestContext);
  app.use(httpLogger);
  // cross-origin: the app (another origin) loads lesson pictures and videos from /media.
  app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
  app.use(cors({ origin: env.CORS_ORIGINS.length > 0 ? env.CORS_ORIGINS : false }));
  app.use(
    express.json({
      limit: "100kb",
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = buf;
      },
    }),
  );

  setupSwagger(app);

  // Lesson pictures, videos and subtitles (local folder for now; run `npm run media:link` once).
  app.use("/media", express.static(path.resolve(env.MEDIA_DIR), { fallthrough: false, maxAge: "7d" }));

  // Test checkout page that stands in for Paymob (PAYMENT_PROVIDER=mock; never in production).
  if (env.PAYMENT_PROVIDER === "mock" && env.NODE_ENV !== "production") app.use("/dev", devCheckoutRouter);

  app.use("/api/v1", router);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}