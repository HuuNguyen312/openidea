//! GitLab merge requests through the `glab` CLI. Authentication is glab's own
//! (`glab auth login`, including self-managed hosts); the project is resolved by glab from
//! the repository's remotes.
//!
//! Every function blocks; callers run them off the UI / command threads.

mod model;

pub use model::*;

use ide_core::cli_process::{CliTool, Decoding, Input, Stream};
use ide_core::{CancellationToken, IdeError, IdeResult};
use ide_vcs::Repo;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

/// API calls normally answer within a few seconds.
const QUICK: Duration = Duration::from_secs(60);
const GLAB: CliTool = CliTool::new("glab", Decoding::Utf8Lossy);

/// Locates the glab executable (GUI apps on macOS have a minimal `PATH`).
pub fn glab_executable() -> Option<PathBuf> {
    ide_core::tool_path::find_glab_executable()
}

fn command(root: &Path, args: &[&str]) -> IdeResult<Command> {
    let exe =
        glab_executable().ok_or_else(|| IdeError::unavailable("glab executable not found; install the GitLab CLI"))?;
    let mut cmd = Command::new(exe);
    cmd.current_dir(root)
        .args(args)
        .env("GLAB_NO_PROMPT", "1")
        .env("NO_PROMPT", "1")
        .env("GLAB_CHECK_UPDATE", "false")
        .env("GLAB_SEND_TELEMETRY", "false")
        .env("PAGER", "cat")
        .env("GLAB_PAGER", "cat")
        .env("NO_COLOR", "1")
        .env("CLICOLOR", "0")
        .env("GIT_TERMINAL_PROMPT", "0");
    tracing::debug!(?args, "glab");
    Ok(cmd)
}

fn failure(stderr: &str, stdout: &str) -> IdeError {
    let msg = [stderr, stdout].iter().map(|s| clean_message(s)).find(|s| !s.is_empty()).unwrap_or("glab failed".into());
    match classify_failure(&msg) {
        GlAvailability::NotLoggedIn { message } | GlAvailability::NotGitLab { message } => {
            IdeError::unavailable(message)
        }
        _ if msg.contains("404") => IdeError::not_found(msg),
        _ => IdeError::internal(msg),
    }
}

fn run(root: &Path, args: &[&str]) -> IdeResult<String> {
    let out = GLAB.run(command(root, args)?, QUICK, None)?;
    if out.success { Ok(out.stdout) } else { Err(failure(&out.stderr, &out.stdout)) }
}

/// The repository of `root`, free to execute: the host runs the `glab_*` commands only in a
/// trusted project.
fn trusted_repo(root: &Path) -> IdeResult<Repo> {
    let repo = Repo::discover(root)?.ok_or_else(|| IdeError::invalid("not a git repository"))?;
    repo.set_execution_allowed(true);
    Ok(repo)
}

/// Whether glab is installed and signed in, and which GitLab project `root` maps to.
pub fn availability(root: &Path) -> GlAvailability {
    if glab_executable().is_none() {
        return GlAvailability::NotInstalled;
    }
    let (project, user) = std::thread::scope(|s| {
        let project = s.spawn(|| GLAB.run(command(root, &["api", "projects/:fullpath"])?, QUICK, None));
        // In a GitLab repository glab picks the remote's host for this call too.
        let user = s.spawn(|| run(root, &["api", "user"]));
        (project.join(), user.join())
    });
    let username = user
        .ok()
        .and_then(Result::ok)
        .and_then(|json| serde_json::from_str::<serde_json::Value>(&json).ok())
        .and_then(|v| v.get("username").and_then(|u| u.as_str()).map(str::to_owned))
        .filter(|u| !u.is_empty());
    match project {
        Ok(Ok(out)) if out.success => match parse_project(&out.stdout) {
            Ok(project) => GlAvailability::Ready { project, username },
            Err(e) => GlAvailability::Error { message: format!("unexpected glab output: {e}") },
        },
        Ok(Ok(out)) => {
            let text = if out.stderr.trim().is_empty() { &out.stdout } else { &out.stderr };
            classify_failure(&clean_message(text))
        }
        Ok(Err(e)) => GlAvailability::Error { message: e.message },
        Err(_) => GlAvailability::Error { message: "glab check panicked".into() },
    }
}

/// A GitLab API call through `glab api`: REST v4 (`projects/<id>/merge_requests`, glab fills
/// in `:fullpath`-style placeholders from the project's remote) or GraphQL (`graphql`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GlApiRequest {
    /// `GET`, `POST`, `PUT`, `DELETE`.
    pub method: String,
    pub endpoint: String,
    /// JSON request body, sent on stdin.
    pub body: Option<String>,
    /// Follow REST pages; the result is the array of all pages' items.
    pub paginate: bool,
}

const METHODS: &[&str] = &["GET", "POST", "PUT", "DELETE"];

/// `glab api` arguments for `req`.
pub fn api_args(req: &GlApiRequest) -> IdeResult<Vec<String>> {
    let method = req.method.to_ascii_uppercase();
    if !METHODS.contains(&method.as_str()) {
        return Err(IdeError::invalid(format!("unsupported HTTP method {}", req.method)));
    }
    let endpoint = req.endpoint.trim();
    if endpoint.is_empty()
        || endpoint.starts_with('-')
        || endpoint.contains("://")
        || endpoint.contains(char::is_whitespace)
    {
        return Err(IdeError::invalid(format!("not a GitLab API endpoint: {endpoint}")));
    }
    let mut args: Vec<String> = vec!["api".into(), "--method".into(), method, endpoint.into()];
    if req.body.is_some() {
        args.push("--input".into());
        args.push("-".into());
    }
    if req.paginate {
        args.push("--paginate".into());
    }
    Ok(args)
}

/// Runs `req`; returns the response body (JSON text, empty for `204 No Content`).
pub fn api(root: &Path, req: &GlApiRequest) -> IdeResult<String> {
    let args = api_args(req)?;
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let input = req.body.as_deref().map(Input::Threaded);
    let out = GLAB.run_with_input(command(root, &refs)?, input, QUICK, None)?;
    if out.success { Ok(out.stdout) } else { Err(failure(&out.stderr, &out.stdout)) }
}

/// `glab mr checkout <iid>`: creates / updates a local branch for the merge request and switches to it.
pub fn checkout(root: &Path, iid: u32, cancel: &CancellationToken, on_output: &dyn Fn(String)) -> IdeResult<()> {
    let n = iid.to_string();
    let mut stdout = String::new();
    let (ok, stderr) = GLAB.stream(command(root, &["mr", "checkout", &n])?, cancel, &mut |stream, line| {
        if stream == Stream::Stdout {
            stdout.push_str(&line);
            stdout.push('\n');
        }
        if !line.trim().is_empty() {
            on_output(line);
        }
    })?;
    if ok { Ok(()) } else { Err(failure(&stderr.join("\n"), &stdout)) }
}

/// Revisions to diff a merge request's files with, present in the local repository.
#[derive(Clone, Debug, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MrDiffRevisions {
    /// GitLab's `diff_refs.base_sha` (the merge base), else the merge base computed locally.
    pub base: String,
    pub head: String,
    /// Changed files with rename information.
    pub files: Vec<ide_vcs::ChangedFile>,
    /// Worktree root the file paths are relative to.
    pub root: ide_core::IpcPath,
}

/// Makes sure the merge request's head and base commits are available locally (fetching
/// `refs/merge-requests/<iid>/head` and the target branch from the matching remote), then
/// returns the revisions to compare.
#[allow(clippy::too_many_arguments)]
pub fn prepare_diff(
    root: &Path,
    iid: u32,
    head_sha: &str,
    base_sha: &str,
    target_branch: &str,
    path_with_namespace: &str,
    cancel: &CancellationToken,
    on_output: &dyn Fn(String),
) -> IdeResult<MrDiffRevisions> {
    let repo = trusted_repo(root)?;
    if !repo.has_commit(head_sha) || (!base_sha.is_empty() && !repo.has_commit(base_sha)) {
        let remotes = repo.remotes()?;
        let remote = remote_for(&remotes, path_with_namespace)
            .or_else(|| remotes.iter().find(|r| r.name == "origin"))
            .or(remotes.first())
            .ok_or_else(|| IdeError::invalid("the repository has no remotes"))?;
        let mut refspecs = vec![format!("refs/merge-requests/{iid}/head")];
        if !target_branch.is_empty() {
            refspecs.push(format!("refs/heads/{target_branch}"));
        }
        repo.fetch_refspecs(&remote.name, &refspecs, cancel, on_output)?;
        if !repo.has_commit(head_sha) {
            return Err(IdeError::not_found(format!("commit {head_sha} of !{iid} could not be fetched")));
        }
    }
    let base = if !base_sha.is_empty() && repo.has_commit(base_sha) {
        repo.merge_base(base_sha, head_sha)?.unwrap_or_else(|| base_sha.to_owned())
    } else {
        format!("{head_sha}~1")
    };
    let files = repo.diff_files(&base, head_sha)?;
    Ok(MrDiffRevisions { base, head: head_sha.to_owned(), files, root: ide_core::IpcPath(repo.root().to_path_buf()) })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(method: &str, endpoint: &str) -> GlApiRequest {
        GlApiRequest { method: method.into(), endpoint: endpoint.into(), body: None, paginate: false }
    }

    #[test]
    fn builds_api_args() {
        let mut r = req("put", "projects/7/merge_requests/3/merge");
        r.body = Some("{}".into());
        r.paginate = true;
        assert_eq!(
            api_args(&r).unwrap(),
            ["api", "--method", "PUT", "projects/7/merge_requests/3/merge", "--input", "-", "--paginate"]
        );
    }

    #[test]
    fn refuses_flags_urls_and_unknown_methods() {
        assert!(api_args(&req("GET", "--hostname")).is_err());
        assert!(api_args(&req("GET", "https://evil.example.com/api")).is_err());
        assert!(api_args(&req("GET", "projects/1 --paginate")).is_err());
        assert!(api_args(&req("PATCH", "projects/1")).is_err());
    }
}
