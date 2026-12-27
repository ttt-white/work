FROM scratch
ARG TARGETARCH
COPY bin/$TARGETARCH/work-relay /work-relay
USER 65532:65532
ENTRYPOINT ["/work-relay"]
CMD ["-listen", ":8787"]
