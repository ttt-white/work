# A common, blocking terminal workload. The DSR reply proves that the terminal
# parsed the very last byte. It does not indicate presentation on the display.
use strict;
use warnings;
use IO::Handle;
use Time::HiRes qw(time usleep);
chdir $ARGV[0] or die $!;
my $saved = qx(stty -g); chomp $saved;
usleep(800000); # allow the initial PTY resize after AppKit window placement
my ($rows, $cols) = split /\s+/, qx(stty size);
system('stty','raw','-echo') == 0 or die $!;
END { system('stty',$saved) if $saved; }
$SIG{ALRM} = sub { die "terminal deadline\n" };
alarm 120;
sub output {
    my $n = 0;
    while ($n < length($_[0])) {
        my $got = syswrite(STDOUT,$_[0],length($_[0])-$n,$n);
        die $! unless $got;
        $n += $got;
    }
}
sub drain {
    output("\e[6n");
    my $s = '';
    while ($s !~ /\e\[(\d+);(\d+)R/) {
        sysread(STDIN, my $part, 256) or die $!;
        $s .= $part;
        die "invalid DSR" if length($s) > 4096;
    }
}
open(my $result, '>', 'response') or die $!;
$result->autoflush(1);
print $result "$cols $rows\n";
output("\e[?25l\e[2J\e[H");
drain();
my $chunk = (('x' x 62) . "\r\n") x 1024;
for (1..13) {
    usleep(70000);
    my $start = time();
    output($chunk) for 1..160;
    drain();
    printf $result "%.4f\n", 1000*(time()-$start);
}
close($result);
output("\e[2J\e[H");
my $y = int($rows/2) - 1;
my $x = int($cols/2) - 6;
my $block = join '', map { "\e[" . ($y+$_) . ";" . $x . "H" . (' ' x 14) } 0..3;
my $phase = 0;
open(my $keys, '>', 'changes') or die $!;
$keys->autoflush(1);
while (1) {
    output("\e[48;2;" . ($phase ? '32;245;75' : '240;35;70') . "m" . $block . "\e[0m");
    print $keys "$phase";
    sysread(STDIN, my $key, 1) or last;
    last if $key eq "\e";
    next unless $key eq "\r" || $key eq "\n";
    $phase = 1 - $phase;
}
output("\e[?25h\e[0m\e[2J\e[H");

# The Work-only probe starts after display sampling, keeping the tests
# independent. It overlays a small, interactive control in the host WebView.
if (-f 'measure-host') {
    for my $pass (1..2) {
        while (!-e "load-$pass") { usleep(2000) }
        open(my $load, '>', "running-$pass") or die $!;
        $load->autoflush(1);
        my $start = time();
        my $count = 0;
        while (!-e "stop-$pass" && time() - $start < 12) {
            output($chunk) for 1..160;
            drain();
            print $load ++$count, "\n";
        }
        close($load);
        open(my $done, '>', "stopped-$pass") or die $!;
        close($done);
    }
}
