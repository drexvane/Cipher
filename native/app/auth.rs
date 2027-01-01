use super::*;
use postgres::{Client, NoTls};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

pub struct Accounts {
    config: V,
    claim: String,
    pub current: Option<(String, String)>,
    file: PathBuf,
    remembered: Option<RememberedSession>,
}

struct RememberedSession {
    token_hash: String,
    expires_at: i64,
}

fn hash(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}
fn password(text: &str, salt: &[u8]) -> Res<[u8; 32]> {
    let mut out = [0; 32];
    let params = scrypt::Params::new(17, 8, 1, 32).map_err(|_| "Invalid password settings")?;
    scrypt::scrypt(text.as_bytes(), salt, &params, &mut out)
        .map_err(|_| "Password processing failed")?;
    Ok(out)
}
impl Accounts {
    pub fn new(home: &Path, old: &Path) -> Res<Self> {
        let path = old.join("postgres-auth.json");
        let config = load(&path, V::Null)?;
        if config.is_null() && (path.exists() || old.join("auth.json").exists()) {
            return Err("The Rust edition requires a valid local PostgreSQL account configuration for this installation.".into());
        }
        let mut auth = Self {
            config,
            claim: id(),
            current: None,
            file: home.join("remember"),
            remembered: None,
        };
        if auth.enabled() {
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                let pg = old.join("postgres");
                let ctl = pg.join("bin/pg_ctl.exe");
                if ctl.is_file() && pg.join("data/PG_VERSION").is_file() {
                    let control = || {
                        let mut cmd = std::process::Command::new(&ctl);
                        cmd.arg("-D")
                            .arg(pg.join("data"))
                            .creation_flags(0x08000000);
                        cmd
                    };
                    if !control().arg("status").output()?.status.success()
                        && !control()
                            .arg("-l")
                            .arg(pg.join("postgres.log"))
                            .args(["-w", "-t", "15", "start"])
                            .output()?
                            .status
                            .success()
                    {
                        return Err("Cipher could not start its local PostgreSQL service.".into());
                    }
                }
            }
            let token = fs::read_to_string(&auth.file).unwrap_or_default();
            if !token.is_empty() {
                if let Ok(mut db) = auth.db() {
                    let token_hash = hash(&token);
                    let row = db.query_opt(
                        "SELECT a.email, a.workspace_id, (EXTRACT(EPOCH FROM s.expires_at) * 1000)::bigint
                         FROM cipher_sessions s JOIN cipher_accounts a ON a.id = s.account_id
                         WHERE s.token_hash = $1 AND s.expires_at > now()",
                        &[&token_hash],
                    )?;
                    if let Some(row) = row {
                        auth.current = Some((row.get(0), row.get(1)));
                        auth.remembered = Some(RememberedSession {
                            token_hash,
                            expires_at: row.get(2),
                        });
                    }
                }
            }
        }
        Ok(auth)
    }
    fn db(&self) -> Res<Client> {
        let mut cfg = string(&self.config["dsn"])
            .parse::<postgres::Config>()
            .map_err(|_| "Invalid database configuration")?;
        if !matches!(cfg.get_hosts(),[postgres::config::Host::Tcp(host)] if host=="127.0.0.1")
            || !cfg.get_hostaddrs().is_empty()
        {
            return Err("Local PostgreSQL required".into());
        }
        cfg.connect_timeout(std::time::Duration::from_secs(5));
        let mut db = cfg
            .connect(NoTls)
            .map_err(|_| "Start Cipher’s local PostgreSQL service and try again.")?;
        db.batch_execute(
            "
            CREATE TABLE IF NOT EXISTS cipher_accounts (
                id UUID PRIMARY KEY, email TEXT UNIQUE NOT NULL,
                workspace_id TEXT UNIQUE NOT NULL,
                password_salt BYTEA NOT NULL, password_hash BYTEA NOT NULL
            );
            CREATE TABLE IF NOT EXISTS cipher_sessions (
                token_hash TEXT PRIMARY KEY,
                account_id UUID NOT NULL REFERENCES cipher_accounts(id) ON DELETE CASCADE,
                expires_at TIMESTAMPTZ NOT NULL
            );",
        )?;
        Ok(db)
    }
    pub fn enabled(&self) -> bool {
        !self.config.is_null()
    }
    pub(super) fn settings_connection(&self, test: bool) -> V {
        let configured = self.enabled();
        let (status, detail) = if !configured {
            (
                "disconnected",
                "This installation uses local workspace mode.",
            )
        } else if !test {
            ("untested", "Managed by the installation.")
        } else if self
            .db()
            .and_then(|mut db| Ok(db.simple_query("SELECT 1")?))
            .is_ok()
        {
            ("connected", "The local account database responded.")
        } else {
            (
                "unavailable",
                "The local account database did not respond or rejected authentication.",
            )
        };
        let endpoint = configured.then(|| string(&self.config["dsn"]).parse::<postgres::Config>().ok())
            .flatten().and_then(|config| {
                matches!(config.get_hosts(), [postgres::config::Host::Tcp(host)] if host == "127.0.0.1")
                    .then(|| format!("127.0.0.1:{}", config.get_ports().first().copied().unwrap_or(5432)))
            });
        json!({"id":"postgresql","label":"PostgreSQL","url":endpoint,"configurable":false,
            "authentication":"Installation-managed account credentials","status":status,"detail":detail})
    }
    pub fn desktop_claim(&self) -> Option<(String, String)> {
        let email = string(&self.config["workspace_email"]);
        if email.is_empty() || string(&self.config["workspace_key"]).is_empty() {
            return None;
        }
        Some((email.to_string(), self.claim.clone()))
    }
    pub fn key(&self) -> Res<&str> {
        if !self.enabled() {
            return Ok("local");
        }
        let key = &self.current.as_ref().ok_or("Sign in first")?.1;
        if key.is_empty() || !key.bytes().all(|v| v.is_ascii_alphanumeric() || v == b'-') {
            return Err("Invalid workspace identifier".into());
        }
        Ok(key)
    }
    fn remembered_until(&self) -> Option<i64> {
        self.current.as_ref()?;
        let session = self.remembered.as_ref()?;
        let token = fs::read_to_string(&self.file).ok()?;
        (session.expires_at > chrono::Utc::now().timestamp_millis()
            && hash(&token) == session.token_hash)
            .then_some(session.expires_at)
    }

    fn clear_remembered(&mut self) {
        if let Some(session) = self.remembered.take() {
            if fs::read_to_string(&self.file).is_ok_and(|token| hash(&token) == session.token_hash)
            {
                let _ = fs::remove_file(&self.file);
            }
        }
    }

    fn forget_session(&mut self) -> Res<()> {
        let (email, _) = self.current.as_ref().ok_or("Sign in first.")?;
        if let Some(session) = self.remembered.as_ref() {
            self.db()?.execute(
                "DELETE FROM cipher_sessions s USING cipher_accounts a
                 WHERE s.account_id = a.id AND a.email = $1 AND s.token_hash = $2",
                &[email, &session.token_hash],
            )?;
            self.clear_remembered();
        }
        Ok(())
    }

    fn change_password(&mut self, body: &V) -> Res<()> {
        let (email, _) = self.current.as_ref().ok_or("Sign in first.")?;
        let current = string(&body["current_password"]);
        let replacement = string(&body["new_password"]);
        if current.is_empty() || current.len() > 1024 {
            return Err("Enter your current password.".into());
        }
        if replacement.chars().count() < 8 || replacement.len() > 1024 {
            return Err("Use at least eight characters and no more than 1024 bytes.".into());
        }
        if current == replacement {
            return Err("Choose a different password.".into());
        }

        let mut db = self.db()?;
        let mut transaction = db.transaction()?;
        let account = transaction
            .query_opt(
                "SELECT id::text, password_salt, password_hash FROM cipher_accounts
                 WHERE email = $1 FOR UPDATE",
                &[email],
            )?
            .ok_or("Sign in first.")?;
        let actual = password(current, account.get(1))?;
        if !bool::from(actual.as_slice().ct_eq(account.get::<_, &[u8]>(2))) {
            return Err("The current password is incorrect.".into());
        }
        let account_id: &str = account.get(0);
        let salt = id().into_bytes();
        let digest = password(replacement, &salt)?;
        transaction.execute(
            "UPDATE cipher_accounts SET password_salt = $1, password_hash = $2 WHERE id = $3::text::uuid",
            &[&salt, &&digest[..], &account_id],
        )?;
        transaction.execute(
            "DELETE FROM cipher_sessions WHERE account_id = $1::text::uuid",
            &[&account_id],
        )?;
        transaction.commit()?;
        self.clear_remembered();
        Ok(())
    }

    pub fn handle(&mut self, method: &str, path: &str, body: &V) -> Res<V> {
        if method == "POST" && self.enabled() {
            if path == "logout" {
                self.current = None;
                self.remembered = None;
                if let Ok(token) = fs::read_to_string(&self.file) {
                    fs::remove_file(&self.file)?;
                    self.db()?.execute(
                        "DELETE FROM cipher_sessions WHERE token_hash=$1",
                        &[&hash(&token)],
                    )?;
                }
            } else if path == "change-password" {
                self.change_password(body)?;
            } else if path == "forget-session" {
                self.forget_session()?;
            } else if matches!(path, "signup" | "password") {
                let email = string(&body["email"]).trim().to_lowercase();
                let pass = string(&body["password"]);
                if !email.contains('@') || email.len() > 254 || pass.len() > 1024 || pass.is_empty()
                {
                    return Err("Check your email and password.".into());
                }
                let mut db = self.db()?;
                if path == "signup" {
                    if pass.chars().count() < 8 {
                        return Err("Use at least eight characters.".into());
                    }
                    let account = id();
                    let existing = string(&self.config["workspace_id"]);
                    let workspace = if self.config["workspace_email"] == email
                        && !existing.is_empty()
                    {
                        let hex = existing.strip_prefix("account-").unwrap_or(existing);
                        if !matches!((existing.len(), hex.len()), (32, 32) | (72, 64))
                            || !hex.bytes().all(|b| b.is_ascii_hexdigit())
                            || self.desktop_claim().is_none()
                            || !bool::from(
                                self.claim
                                    .as_bytes()
                                    .ct_eq(string(&body["workspace_claim"]).as_bytes()),
                            )
                        {
                            return Err("Use the primary Cipher desktop window to claim the existing workspace.".into());
                        }
                        existing.to_owned()
                    } else {
                        format!("local-{account}")
                    };
                    let salt = id().into_bytes();
                    let digest = password(pass, &salt)?;
                    if db.execute("INSERT INTO cipher_accounts(id,email,workspace_id,password_salt,password_hash) VALUES($1::text::uuid,$2,$3,$4,$5) ON CONFLICT(email) DO NOTHING",&[&account,&email,&workspace,&salt,&&digest[..]])?==0{return Err("Email already registered.".into())}
                }
                let row=db.query_opt("SELECT id::text, workspace_id,password_salt,password_hash FROM cipher_accounts WHERE email=$1",&[&email])?;
                let salt: Vec<u8> = row
                    .as_ref()
                    .map(|r| r.get(2))
                    .unwrap_or_else(|| vec![0; 16]);
                let actual = password(pass, &salt)?;
                let row = row.ok_or("Check your email and password.")?;
                if !bool::from(actual.as_slice().ct_eq(row.get::<_, &[u8]>(3))) {
                    return Err("Check your email and password.".into());
                }
                if body["remember"] == true {
                    let token = format!("{}{}", id(), id());
                    let token_hash = hash(&token);
                    let user: String = row.get(0);
                    let session = db.query_one(
                        "INSERT INTO cipher_sessions (token_hash, account_id, expires_at)
                         VALUES($1, $2::text::uuid, now() + interval '30 days')
                         RETURNING (EXTRACT(EPOCH FROM expires_at) * 1000)::bigint",
                        &[&token_hash, &user],
                    )?;
                    if let Err(error) = atomic(&self.file, token.as_bytes()) {
                        let _ = db.execute(
                            "DELETE FROM cipher_sessions WHERE token_hash = $1",
                            &[&token_hash],
                        );
                        return Err(error);
                    }
                    self.remembered = Some(RememberedSession {
                        token_hash,
                        expires_at: session.get(0),
                    });
                } else {
                    if self.file.exists() {
                        fs::remove_file(&self.file)?;
                    }
                    self.remembered = None;
                }
                self.current = Some((email, row.get(1)));
            } else {
                return Err("Unsupported account action".into());
            }
        } else if method != "GET" || !matches!(path, "connections" | "session") {
            return Err("Unsupported account operation".into());
        }
        let account = self.current.as_ref().map(
            |(email, _)| json!({"name":email.split('@').next(),"email":email,"identities":[]}),
        );
        let remembered_until = self.remembered_until();
        Ok(
            json!({"enabled":self.enabled(),"method":"password","account":account,
            "remembered":remembered_until.is_some(),"remembered_until":remembered_until}),
        )
    }
}
