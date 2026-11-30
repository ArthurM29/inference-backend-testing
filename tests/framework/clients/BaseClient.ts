import axios, { AxiosInstance } from 'axios';


export abstract class BaseClient {
  protected readonly http: AxiosInstance;

  constructor(baseURL: string, headers: Record<string, string> = {}) {
    this.http = axios.create({
      baseURL,
      headers,
      validateStatus: () => true, // don't throw on 4xx/5xx; tests assert the status
    });
  }
}
