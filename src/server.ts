import express , {type NextFunction , type Request, type Response} from 'express';
import dotenv from 'dotenv';
import app from './app';

const Port = 3000 ;

app.listen(Port, () => {
  console.log(`Server is running on port ${Port}`);
  console.log(`Swagger docs available at http://localhost:${Port}/api-docs`);
});

