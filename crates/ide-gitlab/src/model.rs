//! IPC types for merge requests and their parsers from `glab api` output.

use serde::{Deserialize, Serialize};
use specta::Type;

/// Whether merge requests can be shown for the project, and why not.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum GlAvailability {
    Ready {
        project: GlProject,
        /// The signed-in user's username.
        username: Option<String>,
    },
    /// No `glab` executable was found.
    NotInstalled,
    /// `glab auth login` has not been run for the host (or the token expired).
    NotLoggedIn {
        message: String,
    },
    /// The project has no GitLab remote (or is not a git repository).
    NotGitLab {
        message: String,
    },
    Error {
        message: String,
    },
}

/// The GitLab project the repository's remote points at.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GlProject {
    pub id: u32,
    /// `group/subgroup/name`.
    pub path_with_namespace: String,
    pub web_url: String,
    pub default_branch: Option<String>,
    /// `merge`, `rebase_merge` or `ff`.
    pub merge_method: String,
    /// `never`, `always`, `default_on` or `default_off`.
    pub squash_option: String,
    /// The signed-in user's access level (10 guest … 50 owner), 0 when unknown.
    pub access_level: u32,
}

#[derive(Deserialize)]
struct RawAccess {
    access_level: Option<u32>,
}

#[derive(Deserialize)]
struct RawPermissions {
    project_access: Option<RawAccess>,
    group_access: Option<RawAccess>,
}

#[derive(Deserialize)]
struct RawProject {
    id: u32,
    path_with_namespace: String,
    web_url: String,
    default_branch: Option<String>,
    merge_method: Option<String>,
    squash_option: Option<String>,
    permissions: Option<RawPermissions>,
}

/// Parses `glab api projects/:fullpath`.
pub fn parse_project(json: &str) -> serde_json::Result<GlProject> {
    let raw: RawProject = serde_json::from_str(json)?;
    let level = |a: Option<RawAccess>| a.and_then(|a| a.access_level).unwrap_or(0);
    let access_level = raw.permissions.map(|p| level(p.project_access).max(level(p.group_access))).unwrap_or_default();
    Ok(GlProject {
        id: raw.id,
        path_with_namespace: raw.path_with_namespace,
        web_url: raw.web_url,
        default_branch: raw.default_branch.filter(|b| !b.is_empty()),
        merge_method: raw.merge_method.unwrap_or_else(|| "merge".into()),
        squash_option: raw.squash_option.unwrap_or_else(|| "default_off".into()),
        access_level,
    })
}

/// What a failed glab command's message means for the Merge Requests view.
pub fn classify_failure(message: &str) -> GlAvailability {
    let lower = message.to_ascii_lowercase();
    let message = message.trim().to_owned();
    // Checked first: glab's "no GitLab remote" message also suggests `glab auth login`.
    if lower.contains("none of the git remotes")
        || lower.contains("not a git repository")
        || lower.contains("no git remotes")
        || lower.contains("unable to expand placeholder")
    {
        GlAvailability::NotGitLab { message }
    } else if lower.contains("glab auth login")
        || lower.contains("not logged in")
        || lower.contains("401 unauthorized")
        || lower.contains("http 401")
        || lower.contains("invalid_token")
        || lower.contains("no token")
    {
        GlAvailability::NotLoggedIn { message }
    } else {
        GlAvailability::Error { message }
    }
}

/// The remote whose URL points at `group/…/name` (any GitLab URL form), if any.
pub fn remote_for<'a>(remotes: &'a [ide_vcs::Remote], path_with_namespace: &str) -> Option<&'a ide_vcs::Remote> {
    let want = path_with_namespace.to_ascii_lowercase();
    remotes.iter().find(|r| {
        let url = r.url.trim_end_matches('/').to_ascii_lowercase();
        let url = url.strip_suffix(".git").unwrap_or(&url);
        url.ends_with(&format!("/{want}")) || url.ends_with(&format!(":{want}"))
    })
}

/// Strips glab's boxed `ERROR` banner and blank padding from its error output.
pub fn clean_message(text: &str) -> String {
    text.lines().map(str::trim).filter(|l| !l.is_empty() && *l != "ERROR").collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_project_with_the_higher_of_project_and_group_access() {
        let json = r#"{"id":42,"path_with_namespace":"g/sub/app","web_url":"https://gitlab.example.com/g/sub/app",
            "default_branch":"main","merge_method":"ff","squash_option":"always",
            "permissions":{"project_access":{"access_level":30},"group_access":{"access_level":40}}}"#;
        let p = parse_project(json).unwrap();
        assert_eq!(p.id, 42);
        assert_eq!(p.path_with_namespace, "g/sub/app");
        assert_eq!(p.default_branch.as_deref(), Some("main"));
        assert_eq!(p.merge_method, "ff");
        assert_eq!(p.squash_option, "always");
        assert_eq!(p.access_level, 40);
    }

    #[test]
    fn defaults_missing_project_fields() {
        let p = parse_project(r#"{"id":1,"path_with_namespace":"a/b","web_url":"u","default_branch":""}"#).unwrap();
        assert_eq!(p.default_branch, None);
        assert_eq!(p.merge_method, "merge");
        assert_eq!(p.access_level, 0);
    }

    #[test]
    fn classifies_failures() {
        let not_gitlab = "unable to expand placeholder in path: none of the git remotes configured for this \
            repository point to a known GitLab host. Please use `glab auth login` to authenticate";
        assert!(matches!(classify_failure(not_gitlab), GlAvailability::NotGitLab { .. }));
        assert!(matches!(
            classify_failure("401 Unauthorized. Run `glab auth login`"),
            GlAvailability::NotLoggedIn { .. }
        ));
        assert!(matches!(classify_failure("502 Bad Gateway"), GlAvailability::Error { .. }));
    }

    #[test]
    fn finds_the_remote_of_a_nested_project() {
        let remotes = vec![
            ide_vcs::Remote { name: "gh".into(), url: "git@github.com:me/app.git".into(), resolved_url: None },
            ide_vcs::Remote {
                name: "origin".into(),
                url: "git@gitlab.com:Group/Sub/App.git".into(),
                resolved_url: None,
            },
        ];
        assert_eq!(remote_for(&remotes, "group/sub/app").map(|r| r.name.as_str()), Some("origin"));
        assert!(remote_for(&remotes, "sub/other").is_none());
    }

    #[test]
    fn cleans_glab_error_banner() {
        assert_eq!(clean_message("   \n   ERROR  \n   \n  no token found\n  try again \n"), "no token found try again");
    }
}
