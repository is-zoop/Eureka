use std::{
    io::{self, Read},
    net::TcpStream,
    time::{Duration, Instant},
};

pub(super) fn read_status(stream: &mut TcpStream, timeout: Duration) -> io::Result<u16> {
    let deadline = Instant::now() + timeout;
    let mut headers = [0; 4096];
    let mut size = 0;
    loop {
        if size == headers.len() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "response headers too large",
            ));
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(io::ErrorKind::TimedOut.into());
        }
        stream.set_read_timeout(Some(remaining))?;
        match stream.read(&mut headers[size..]) {
            Ok(0) => return Err(io::ErrorKind::UnexpectedEof.into()),
            Ok(count) => size += count,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
        if headers[..size].windows(4).any(|bytes| bytes == b"\r\n\r\n") {
            let line_end = headers[..size]
                .windows(2)
                .position(|bytes| bytes == b"\r\n")
                .unwrap_or(0);
            let mut parts = headers[..line_end].split(|byte| *byte == b' ');
            if matches!(parts.next(), Some(b"HTTP/1.0" | b"HTTP/1.1")) {
                if let Some(status) = parts
                    .next()
                    .filter(|status| status.len() == 3)
                    .and_then(|status| std::str::from_utf8(status).ok())
                    .and_then(|status| status.parse::<u16>().ok())
                    .filter(|status| (200..=599).contains(status))
                {
                    return Ok(status);
                }
            }
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "invalid response status",
            ));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Write, net::TcpListener, sync::mpsc, thread};

    #[test]
    fn accepts_complete_confirmation_without_waiting_for_disconnect() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (done, wait) = mpsc::channel();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .write_all(b"HTTP/1.1 204 No Content\r\nConnection: keep-alive\r\n")
                .unwrap();
            socket.write_all(b"\r\n").unwrap();
            wait.recv_timeout(Duration::from_secs(5)).unwrap();
        });
        let status = read_status(&mut client, Duration::from_secs(2));
        done.send(()).unwrap();
        server.join().unwrap();
        assert_eq!(status.unwrap(), 204);
    }

    #[test]
    fn rejects_a_truncated_confirmation() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (mut server, _) = listener.accept().unwrap();
        server.write_all(b"HTTP/1.1 204 No Content\r\n").unwrap();
        drop(server);
        assert_eq!(
            read_status(&mut client, Duration::from_secs(2))
                .unwrap_err()
                .kind(),
            io::ErrorKind::UnexpectedEof
        );
    }
}
