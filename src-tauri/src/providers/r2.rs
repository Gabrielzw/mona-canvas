use super::settings::{R2Credentials, Settings};
use crate::config::{AppError, AppResult};
use chrono::Utc;
use hmac::{Hmac, Mac};
use reqwest::{Client, Method, Url};
use sha2_10::{Digest, Sha256};
use std::{sync::Mutex, time::Duration};

type HmacSha256 = Hmac<Sha256>;

/// Uploads task-scoped media to a private R2 bucket and exposes only signed,
/// short-lived read URLs to the configured video provider.
pub(crate) struct R2Storage {
    client: Client,
    endpoint: Url,
    bucket: String,
    region: String,
    access_key_id: String,
    secret_access_key: String,
    ttl: Duration,
    temporary_keys: Mutex<Vec<String>>,
}

impl R2Storage {
    pub(crate) fn new(settings: &Settings, credentials: R2Credentials) -> AppResult<Self> {
        if settings.r2_endpoint.is_empty() || settings.r2_bucket.is_empty() {
            return Err(AppError::Ai("请先配置 Cloudflare R2 端点和存储桶".into()));
        }
        let endpoint = Url::parse(&settings.r2_endpoint)
            .map_err(|_| AppError::Ai("R2 S3 API 端点无效".into()))?;
        let client = Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(300))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| AppError::Ai("无法初始化 R2 网络连接".into()))?;
        Ok(Self {
            client,
            endpoint,
            bucket: settings.r2_bucket.clone(),
            region: settings.r2_region.clone(),
            access_key_id: credentials.access_key_id,
            secret_access_key: credentials.secret_access_key,
            ttl: Duration::from_secs(u64::from(settings.r2_url_ttl_minutes) * 60),
            temporary_keys: Mutex::new(Vec::new()),
        })
    }

    fn host(&self) -> AppResult<String> {
        let host = self
            .endpoint
            .host_str()
            .ok_or_else(|| AppError::Ai("R2 端点缺少主机名".into()))?;
        Ok(match self.endpoint.port() {
            Some(port) => format!("{host}:{port}"),
            None => host.to_owned(),
        })
    }

    fn origin(&self) -> String {
        self.endpoint.origin().ascii_serialization()
    }

    fn object_path(&self, key: &str) -> String {
        format!(
            "/{}/{}",
            aws_encode(&self.bucket),
            key.split('/').map(aws_encode).collect::<Vec<_>>().join("/")
        )
    }

    fn scope(&self, date: &str) -> String {
        format!("{date}/{}/s3/aws4_request", self.region)
    }

    fn authorization(
        &self,
        method: &str,
        path: &str,
        date_time: &str,
        date: &str,
        payload_hash: &str,
        content_type: Option<&str>,
    ) -> AppResult<String> {
        let host = self.host()?;
        let (canonical_headers, signed_headers) = if let Some(mime) = content_type {
            (
                format!(
                    "content-type:{mime}\nhost:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{date_time}\n"
                ),
                "content-type;host;x-amz-content-sha256;x-amz-date",
            )
        } else {
            (
                format!(
                    "host:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{date_time}\n"
                ),
                "host;x-amz-content-sha256;x-amz-date",
            )
        };
        let canonical_request =
            format!("{method}\n{path}\n\n{canonical_headers}\n{signed_headers}\n{payload_hash}");
        let scope = self.scope(date);
        let string_to_sign = format!(
            "AWS4-HMAC-SHA256\n{date_time}\n{scope}\n{}",
            sha256_hex(canonical_request.as_bytes())
        );
        let signature = hex(&hmac(
            &signing_key(&self.secret_access_key, date, &self.region),
            string_to_sign.as_bytes(),
        ));
        Ok(format!(
            "AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={signed_headers}, Signature={signature}",
            self.access_key_id
        ))
    }

    async fn signed_object_request(
        &self,
        method: Method,
        key: &str,
        body: Vec<u8>,
        content_type: Option<&str>,
    ) -> AppResult<()> {
        let date_time = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
        let date = &date_time[..8];
        let payload_hash = sha256_hex(&body);
        let path = self.object_path(key);
        let authorization = self.authorization(
            method.as_str(),
            &path,
            &date_time,
            date,
            &payload_hash,
            content_type,
        )?;
        let url = Url::parse(&format!("{}{path}", self.origin()))
            .map_err(|_| AppError::Ai("R2 对象地址无效".into()))?;
        let mut request = self
            .client
            .request(method, url)
            .header("x-amz-date", &date_time)
            .header("x-amz-content-sha256", payload_hash)
            .header("authorization", authorization)
            .body(body);
        if let Some(mime) = content_type {
            request = request.header("content-type", mime);
        }
        let response = request
            .send()
            .await
            .map_err(|_| AppError::Ai("R2 请求失败，请检查端点、桶名、凭据和网络".into()))?;
        if !response.status().is_success() {
            return Err(AppError::Ai(format!(
                "R2 请求失败（HTTP {}），请检查凭据权限和桶配置",
                response.status().as_u16()
            )));
        }
        Ok(())
    }

    fn presigned_get(&self, key: &str) -> AppResult<String> {
        let date_time = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
        let date = &date_time[..8];
        let path = self.object_path(key);
        let host = self.host()?;
        let scope = self.scope(date);
        let credential = format!("{}/{scope}", self.access_key_id);
        let mut query = vec![
            ("X-Amz-Algorithm", "AWS4-HMAC-SHA256".to_owned()),
            ("X-Amz-Credential", credential),
            ("X-Amz-Date", date_time.clone()),
            ("X-Amz-Expires", self.ttl.as_secs().to_string()),
            ("X-Amz-SignedHeaders", "host".to_owned()),
        ];
        query.sort_by_key(|(name, _)| *name);
        let canonical_query = query
            .iter()
            .map(|(name, value)| format!("{}={}", aws_encode(name), aws_encode(value)))
            .collect::<Vec<_>>()
            .join("&");
        let canonical_request =
            format!("GET\n{path}\n{canonical_query}\nhost:{host}\n\nhost\nUNSIGNED-PAYLOAD");
        let string_to_sign = format!(
            "AWS4-HMAC-SHA256\n{date_time}\n{scope}\n{}",
            sha256_hex(canonical_request.as_bytes())
        );
        let signature = hex(&hmac(
            &signing_key(&self.secret_access_key, date, &self.region),
            string_to_sign.as_bytes(),
        ));
        let url = format!(
            "{}{path}?{canonical_query}&X-Amz-Signature={signature}",
            self.origin()
        );
        Url::parse(&url)
            .map(|url| url.into())
            .map_err(|_| AppError::Ai("无法创建 R2 临时读取链接".into()))
    }

    pub(crate) async fn upload(&self, bytes: Vec<u8>, mime: &str) -> AppResult<String> {
        let key = format!("mona-canvas/temp/{}", uuid::Uuid::new_v4());
        // Register before the network await so cancellation cannot lose track
        // of an object whose PUT may have reached R2.
        self.temporary_keys.lock().unwrap().push(key.clone());
        self.signed_object_request(Method::PUT, &key, bytes, Some(mime))
            .await?;
        self.presigned_get(&key)
    }

    pub(crate) async fn cleanup(&self) {
        let keys = std::mem::take(&mut *self.temporary_keys.lock().unwrap());
        for key in keys {
            if self
                .signed_object_request(Method::DELETE, &key, Vec::new(), None)
                .await
                .is_err()
            {
                // Do not log object keys, signed URLs, or provider credentials.
                log::warn!("R2 临时素材清理失败；桶生命周期规则将负责兜底");
            }
        }
    }
}

impl Drop for R2Storage {
    fn drop(&mut self) {
        let keys = std::mem::take(self.temporary_keys.get_mut().unwrap());
        if keys.is_empty() {
            return;
        }
        let endpoint = self.endpoint.clone();
        let bucket = self.bucket.clone();
        let region = self.region.clone();
        let access_key_id = self.access_key_id.clone();
        let secret_access_key = self.secret_access_key.clone();
        let client = self.client.clone();
        let ttl = self.ttl;
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            log::warn!("R2 临时素材未能立即清理；桶生命周期规则将负责兜底");
            return;
        };
        runtime.spawn(async move {
            let storage = R2Storage {
                client,
                endpoint,
                bucket,
                region,
                access_key_id,
                secret_access_key,
                ttl,
                temporary_keys: Mutex::new(Vec::new()),
            };
            for key in keys {
                if storage
                    .signed_object_request(Method::DELETE, &key, Vec::new(), None)
                    .await
                    .is_err()
                {
                    log::warn!("R2 临时素材清理失败；桶生命周期规则将负责兜底");
                }
            }
        });
    }
}

fn aws_encode(value: &str) -> String {
    let mut output = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            output.push(char::from(byte));
        } else {
            output.push('%');
            output.push(char::from(b"0123456789ABCDEF"[(byte >> 4) as usize]));
            output.push(char::from(b"0123456789ABCDEF"[(byte & 0x0f) as usize]));
        }
    }
    output
}

fn hex(bytes: &[u8]) -> String {
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        output.push(char::from(b"0123456789abcdef"[(byte >> 4) as usize]));
        output.push(char::from(b"0123456789abcdef"[(byte & 0x0f) as usize]));
    }
    output
}

fn sha256_hex(bytes: impl AsRef<[u8]>) -> String {
    hex(&Sha256::digest(bytes))
}

fn hmac(key: &[u8], message: &[u8]) -> Vec<u8> {
    let mut mac = HmacSha256::new_from_slice(key).expect("HMAC accepts keys of any size");
    mac.update(message);
    mac.finalize().into_bytes().to_vec()
}

fn signing_key(secret: &str, date: &str, region: &str) -> Vec<u8> {
    let secret = format!("AWS4{secret}");
    let date_key = hmac(secret.as_bytes(), date.as_bytes());
    let region_key = hmac(&date_key, region.as_bytes());
    let service_key = hmac(&region_key, b"s3");
    hmac(&service_key, b"aws4_request")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
        thread,
    };

    fn receive_request(stream: &mut std::net::TcpStream) -> (String, String, String, Vec<u8>) {
        let mut reader = BufReader::new(stream);
        let mut first = String::new();
        reader.read_line(&mut first).unwrap();
        let mut headers = String::new();
        let mut content_length = 0usize;
        loop {
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            if line.trim().is_empty() {
                break;
            }
            if let Some((name, value)) = line.split_once(':') {
                if name.eq_ignore_ascii_case("content-length") {
                    content_length = value.trim().parse().unwrap_or(0);
                }
            }
            headers.push_str(&line);
        }
        let mut body = vec![0; content_length];
        reader.read_exact(&mut body).unwrap();
        let method = first.split_whitespace().next().unwrap_or("").to_owned();
        (method, first, headers, body)
    }

    fn header<'a>(headers: &'a str, target: &str) -> &'a str {
        headers
            .lines()
            .find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.eq_ignore_ascii_case(target).then_some(value.trim())
            })
            .unwrap_or_else(|| panic!("missing header {target}"))
    }

    fn verify_put_signature(first: &str, headers: &str, body: &[u8], secret: &str) {
        let path = first.split_whitespace().nth(1).unwrap();
        let date_time = header(headers, "x-amz-date");
        let date = &date_time[..8];
        let payload_hash = header(headers, "x-amz-content-sha256");
        assert_eq!(payload_hash, sha256_hex(body));
        let host = header(headers, "host");
        let content_type = header(headers, "content-type");
        let auth = header(headers, "authorization");
        let signed_headers = auth
            .split("SignedHeaders=")
            .nth(1)
            .unwrap()
            .split(',')
            .next()
            .unwrap();
        let signature = auth.split("Signature=").nth(1).unwrap();
        let scope = auth
            .split("Credential=test-access-id/")
            .nth(1)
            .unwrap()
            .split(',')
            .next()
            .unwrap();
        let canonical_headers = format!(
            "content-type:{content_type}\nhost:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{date_time}\n"
        );
        let canonical_request =
            format!("PUT\n{path}\n\n{canonical_headers}\n{signed_headers}\n{payload_hash}");
        let string_to_sign = format!(
            "AWS4-HMAC-SHA256\n{date_time}\n{scope}\n{}",
            sha256_hex(canonical_request.as_bytes())
        );
        let expected = hex(&hmac(
            &signing_key(secret, date, "auto"),
            string_to_sign.as_bytes(),
        ));
        assert_eq!(
            signature, expected,
            "invalid presigned signature for canonical request: {canonical_request}"
        );
    }

    fn verify_presigned_get_signature(raw: &str, secret: &str) {
        let url = Url::parse(raw).unwrap();
        let mut query = url
            .query_pairs()
            .filter(|(name, _)| name != "X-Amz-Signature")
            .map(|(name, value)| (name.into_owned(), value.into_owned()))
            .collect::<Vec<_>>();
        query.sort_by(|a, b| a.0.cmp(&b.0));
        let canonical_query = query
            .iter()
            .map(|(name, value)| format!("{}={}", aws_encode(name), aws_encode(value)))
            .collect::<Vec<_>>()
            .join("&");
        let date_time = query
            .iter()
            .find(|(name, _)| name == "X-Amz-Date")
            .unwrap()
            .1
            .as_str();
        let date = &date_time[..8];
        let scope = query
            .iter()
            .find(|(name, _)| name == "X-Amz-Credential")
            .unwrap()
            .1
            .split("test-access-id/")
            .nth(1)
            .unwrap();
        let signature = url
            .query_pairs()
            .find(|(name, _)| name == "X-Amz-Signature")
            .unwrap()
            .1
            .into_owned();
        let host = match url.port() {
            Some(port) => format!("{}:{port}", url.host_str().unwrap()),
            None => url.host_str().unwrap().to_owned(),
        };
        let canonical_request = format!(
            "GET\n{}\n{canonical_query}\nhost:{host}\n\nhost\nUNSIGNED-PAYLOAD",
            url.path()
        );
        let string_to_sign = format!(
            "AWS4-HMAC-SHA256\n{date_time}\n{scope}\n{}",
            sha256_hex(canonical_request.as_bytes())
        );
        let expected = hex(&hmac(
            &signing_key(secret, date, "auto"),
            string_to_sign.as_bytes(),
        ));
        assert_eq!(
            signature,
            expected,
            "invalid presigned signature: path={} query={} scope={} host={}",
            url.path(),
            canonical_query,
            scope,
            host
        );
    }

    #[test]
    fn aws_encoding_and_signing_key_use_sigv4_rules() {
        assert_eq!(aws_encode("a/b c~"), "a%2Fb%20c~");
        let key = signing_key("secret", "20261223", "auto");
        assert_eq!(key.len(), 32);
        assert_eq!(hex(&hmac(&key, b"message")).len(), 64);
    }

    #[tokio::test]
    async fn uploads_signs_and_deletes_a_task_scoped_object_without_generation_calls() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let server = thread::spawn(move || {
            let mut requests = Vec::new();
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                let (method, first, headers, body) = receive_request(&mut stream);
                requests.push((method, first, headers, body));
                stream
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                    .unwrap();
            }
            requests
        });

        let storage = R2Storage::new(
            &Settings {
                r2_endpoint: endpoint,
                r2_bucket: "mona-test".into(),
                r2_region: "auto".into(),
                r2_url_ttl_minutes: 60,
                ..Settings::default()
            },
            R2Credentials {
                access_key_id: "test-access-id".into(),
                secret_access_key: "test-secret-key".into(),
            },
        )
        .unwrap();
        let url = storage
            .upload(b"fake-media".to_vec(), "video/mp4")
            .await
            .unwrap();
        assert!(url.contains("X-Amz-Signature="));
        assert!(url.contains("X-Amz-Credential=test-access-id%2F"));
        assert!(!url.contains("test-secret-key"));
        verify_presigned_get_signature(&url, "test-secret-key");
        storage.cleanup().await;

        let requests = server.join().unwrap();
        assert_eq!(requests.len(), 2);
        assert_eq!(requests[0].0, "PUT");
        assert!(requests[0].1.contains("/mona-test/mona-canvas/temp/"));
        assert!(requests[0]
            .2
            .to_ascii_lowercase()
            .contains("content-type: video/mp4"));
        assert!(requests[0]
            .2
            .contains("AWS4-HMAC-SHA256 Credential=test-access-id/"));
        assert_eq!(requests[0].3, b"fake-media");
        verify_put_signature(
            &requests[0].1,
            &requests[0].2,
            &requests[0].3,
            "test-secret-key",
        );
        assert_eq!(requests[1].0, "DELETE");
        assert!(requests[1].1.contains("/mona-test/mona-canvas/temp/"));
    }
}
