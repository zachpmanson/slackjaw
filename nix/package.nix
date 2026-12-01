{ lib, stdenv, nodejs_24, pnpm, pnpmConfigHook, fetchPnpmDeps, makeWrapper }:

let
  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../app.ts
      ../bridge
      ../listeners
      ../package.json
      ../pnpm-lock.yaml
      ../pnpm-workspace.yaml
      ../tsconfig.json
    ];
  };
in
stdenv.mkDerivation (finalAttrs: {
  pname = "slackjaw";
  version = "1.0.0";
  inherit src;

  pnpmDeps = fetchPnpmDeps {
    inherit (finalAttrs) pname version src;
    fetcherVersion = 3;
    # Update on lockfile changes: `nix build` prints the expected hash on mismatch.
    hash = "sha256-i6kzi9Pyf1Q8jz31NH4eQP/pUhmpsqfP9hnDeAUyWAg=";
  };

  nativeBuildInputs = [ nodejs_24 pnpm pnpmConfigHook makeWrapper ];

  buildPhase = ''
    runHook preBuild
    pnpm build
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    CI=true pnpm prune --prod --ignore-scripts
    mkdir -p $out/lib/slackjaw
    cp -r dist node_modules package.json $out/lib/slackjaw/
    makeWrapper ${lib.getExe nodejs_24} $out/bin/slackjaw --add-flags $out/lib/slackjaw/dist/app.js
    runHook postInstall
  '';

  meta = {
    description = "Slack to XMPP bridge";
    homepage = "https://github.com/zachpmanson/slackjaw";
    license = lib.licenses.mit;
    mainProgram = "slackjaw";
  };
})
