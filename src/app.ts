import cors from "cors";
import express, { type Router } from "express";
import helmet from "helmet";
import { env } from "./config/env";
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
  app.use(helmet());
  app.use(cors({ origin: env.CORS_ORIGINS.length > 0 ? env.CORS_ORIGINS : false }));
  app.use(
    express.json({
      limit: "100kb",
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = buf;
      },
    }),
  );

  app.use("/api/v1", router);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}