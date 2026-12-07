import fs from 'node:fs';
import path from 'node:path';
import type { Express } from 'express';
import swaggerUi from 'swagger-ui-express';
import yaml from 'js-yaml';

export function setupSwagger(app: Express): void {
  const specPath = path.resolve(process.cwd(), 'docs', 'openapi.yaml');

  if (!fs.existsSync(specPath)) {
    throw new Error(`OpenAPI spec not found at: ${specPath}`);
  }

  
  const swaggerDocument = yaml.load(fs.readFileSync(specPath, 'utf8')) as Record<string, unknown>;

  app.use(
    '/api-docs',
    swaggerUi.serve,
    swaggerUi.setup(swaggerDocument, {
      explorer: true,
      swaggerOptions: {
        persistAuthorization: true,
      },
    })
  );
}