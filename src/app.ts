import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import dotenv from 'dotenv';
import {setupSwagger} from './config/swagger';

const app = express();
setupSwagger(app);
export default app;

