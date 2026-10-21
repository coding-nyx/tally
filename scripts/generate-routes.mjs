import { Generator, getConfig } from "@tanstack/router-generator";
const root = process.cwd();
const config = getConfig({ routesDirectory: "./src/routes", generatedRouteTree: "./src/routeTree.gen.ts", routeFileIgnorePrefix: "-", quoteStyle: "double", semicolons: true }, root);
const generator = new Generator({ config, root });
await generator.run();
console.log("route tree generated");
