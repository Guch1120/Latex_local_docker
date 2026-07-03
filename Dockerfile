FROM paperist/texlive-ja@sha256:a1d01289f7467fb360de992f42a1e93a18d361939d52932f07dd6f3bdd393f71

WORKDIR /workdir

# 実行に必要なパッケージだけを追加し、aptキャッシュを残さない。
RUN apt-get update && apt-get install -y --no-install-recommends git openssh-client python3 python3-pip python3-venv \
    && rm -rf /var/lib/apt/lists/*

# Create a virtual environment and install python dependencies
ENV VIRTUAL_ENV=/opt/venv
RUN python3 -m venv $VIRTUAL_ENV
ENV PATH="$VIRTUAL_ENV/bin:$PATH"

RUN pip install --no-cache-dir \
    "fastapi==0.116.1" \
    "uvicorn==0.35.0" \
    "python-multipart==0.0.20"

CMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8000", "--reload"]
