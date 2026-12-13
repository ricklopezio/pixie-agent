process.env.PATH = `${process.cwd()}/.runtime/bin:${process.env.PATH}`;
process.env.UV_PYTHON_INSTALL_DIR = `${process.cwd()}/.runtime/python`;
process.env.UV_PYTHON = '3.12';
await import('./start-runtime.mjs');
