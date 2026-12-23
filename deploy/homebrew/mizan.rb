class Mizan < Formula
  desc "Local-first headless AI control plane, SQLite FTS5 MCP hub & daemon"
  homepage "https://github.com/csa7mdm/mizan"
  url "https://registry.npmjs.org/mizan-os/-/mizan-os-1.7.1.tgz"
  sha256 "0f61c52234c09757c141c5192198df8cc827985f04837bc785ac3cf57f281661"
  license "MIT"

  depends_on "node"

  def install
    system "npm", "install", *std_npm_args
    bin.install_symlink Dir["#{libexec}/bin/*"]
  end

  test do
    assert_match "mizan.daemon.status.v1", shell_output("#{bin}/mizan daemon status --json")
  end
end
