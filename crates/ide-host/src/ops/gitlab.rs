//! GitLab merge requests (`ide-gitlab`, through the `glab` CLI) for the project of the window.
//!
//! Runs on the project host (`Host` locally, `openidea-server` in a remote window) so remote
//! projects use the remote host's `glab` CLI and credentials.

use super::{Channel, blocking};
use crate::Host;
use ide_command::command;
use ide_core::{IdeError, IdeResult, RequestId};
use ide_gitlab::{GlApiRequest, GlAvailability, MrDiffRevisions};
use std::path::{Path, PathBuf};

/// The working directory of glab: the project repository `repo` names, else the project's
/// primary repository.
fn root(host: &Host, window: &str, repo: Option<PathBuf>) -> IdeResult<PathBuf> {
    let project = host.project(window)?;
    if !project.git_enabled() {
        return Err(IdeError::unavailable("Git integration is disabled in Settings › Version Control › Git"));
    }
    let repos = project.repos();
    match repo {
        Some(at) => match repos.at_root(&at) {
            Some(r) => Ok(r.root().to_path_buf()),
            None => Err(IdeError::unavailable(format!("{} is not a git repository of the project", at.display()))),
        },
        None => Ok(repos.primary().map_or_else(|| project.root.clone(), |r| r.root().to_path_buf())),
    }
}

fn vcs_changed(host: &Host, window: &str, root: &Path) {
    if let Ok(p) = host.project(window) {
        p.sink.emit(ide_core::IdeEvent::VcsChanged { root: ide_core::IpcPath(root.to_path_buf()) });
    }
}

#[command(trust = trusted)]
pub async fn glab_availability(host: &Host, window: &str, repo: Option<PathBuf>) -> IdeResult<GlAvailability> {
    let root = root(host, window, repo)?;
    blocking(move || Ok(ide_gitlab::availability(&root))).await
}

/// A GitLab REST / GraphQL call through `glab api`; returns the response body.
#[command(trust = trusted)]
pub async fn glab_api(host: &Host, window: &str, repo: Option<PathBuf>, request: GlApiRequest) -> IdeResult<String> {
    let root = root(host, window, repo)?;
    blocking(move || ide_gitlab::api(&root, &request)).await
}

#[command(trust = trusted)]
pub async fn glab_mr_checkout(
    host: &Host,
    window: &str,
    repo: Option<PathBuf>,
    request: RequestId,
    iid: u32,
    on_output: Channel<String>,
) -> IdeResult<()> {
    let root = root(host, window, repo)?;
    let cancel = host.begin_request(request);
    let dir = root.clone();
    let result = blocking(move || {
        ide_gitlab::checkout(&dir, iid, &cancel, &|line| {
            let _ = on_output.send(line);
        })
    })
    .await;
    host.end_request(request);
    vcs_changed(host, window, &root);
    result
}

/// Fetches what is missing to diff a merge request locally; returns the revisions to compare.
#[command(trust = trusted)]
#[allow(clippy::too_many_arguments)]
pub async fn glab_mr_prepare_diff(
    host: &Host,
    window: &str,
    repo: Option<PathBuf>,
    request: RequestId,
    iid: u32,
    head_sha: String,
    base_sha: String,
    target_branch: String,
    path_with_namespace: String,
    on_output: Channel<String>,
) -> IdeResult<MrDiffRevisions> {
    let root = root(host, window, repo)?;
    let git = host.project(window)?.git_executable();
    let cancel = host.begin_request(request);
    let result = blocking(move || {
        let output = |line: String| {
            let _ = on_output.send(line);
        };
        ide_vcs::with_git_executable(git.as_deref(), || {
            ide_gitlab::prepare_diff(
                &root,
                iid,
                &head_sha,
                &base_sha,
                &target_branch,
                &path_with_namespace,
                &cancel,
                &output,
            )
        })
    })
    .await;
    host.end_request(request);
    result
}

ide_command::domain!(
    gitlab:
    glab_api,
    glab_availability,
    glab_mr_checkout,
    glab_mr_prepare_diff,
);

#[cfg(test)]
mod tests {
    use crate::catalogue::TrustClass;
    use crate::rpc::Dispatcher;

    #[test]
    fn registers_gitlab_commands_on_the_remote_rpc_dispatcher() {
        let dispatcher = Dispatcher::standard();
        for name in ["glab_api", "glab_availability", "glab_mr_checkout", "glab_mr_prepare_diff"] {
            assert_eq!(dispatcher.trust(name), Some(TrustClass::Trusted), "{name}");
        }
    }
}
