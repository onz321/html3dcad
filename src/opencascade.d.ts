declare module 'opencascade.js/dist/opencascade.wasm.js' {
  interface OcctFactoryOptions {
    wasmBinary?: Uint8Array;
    locateFile?: (path: string, prefix?: string) => string;
    [key: string]: unknown;
  }
  const opencascadeFactory: (options?: OcctFactoryOptions) => Promise<any>;
  export default opencascadeFactory;
}
